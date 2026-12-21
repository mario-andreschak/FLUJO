import { loadCollectionItem, saveCollectionItem } from '@/utils/storage/backend';
import { retryTransientFileOperation } from '@/utils/transientFileRetry';
import { workspaceCacheKey } from '@/utils/workspace';
import type { UltrateamSettings } from '@/shared/types/ultrateam';
import { isHostedCustomer } from '@/backend/services/security/hostedCustomer';

/**
 * Ultrateam settings (whether outside members may run, and where) and which
 * chats offer the team tools. Shared by the team tools, the team API and the
 * member actions.
 */

const SETTINGS = 'ultrateam-settings';

const host = globalThis as typeof globalThis & { __flujoUltrateamChats?: Set<string> };
const enabledChats = (): Set<string> => (host.__flujoUltrateamChats ??= new Set());

export async function loadUltrateamSettings(): Promise<UltrateamSettings> {
  const saved = await retryTransientFileOperation(() => loadCollectionItem<Partial<UltrateamSettings> | null>(SETTINGS, 'settings', null), { label: 'ultrateam-settings-read' });
  return { outsideAllowed: saved?.outsideAllowed === true && !isHostedCustomer(), ...(typeof saved?.outsideFolder === 'string' && saved.outsideFolder.trim() ? { outsideFolder: saved.outsideFolder.trim() } : {}) };
}

export async function saveUltrateamSettings(settings: UltrateamSettings): Promise<UltrateamSettings> {
  const clean: UltrateamSettings = { outsideAllowed: settings.outsideAllowed === true, ...(settings.outsideFolder?.trim() ? { outsideFolder: settings.outsideFolder.trim() } : {}) };
  await retryTransientFileOperation(() => saveCollectionItem(SETTINGS, 'settings', clean), { label: 'ultrateam-settings-save' });
  return clean;
}

/** A chat that has (or had) a team keeps its team tools. */
export function enableUltrateamChat(conversationId: string): void {
  enabledChats().add(workspaceCacheKey(conversationId));
}

export function isUltrateamChat(conversationId: string): boolean {
  return enabledChats().has(workspaceCacheKey(conversationId));
}

/** An outside member the proposal gave no folder works in the folder from the settings. */
export function withOutsideFolder(member: unknown, folder: string | undefined): unknown {
  if (!folder || !member || typeof member !== 'object') return member;
  const outside = (member as { outside?: unknown }).outside;
  return outside && typeof outside === 'object' && !(outside as { folder?: unknown }).folder ? { ...member, outside: { ...outside, folder } } : member;
}

export function withOutsideFolders(args: Record<string, unknown>, folder: string | undefined): Record<string, unknown> {
  if (!folder || !Array.isArray(args.members)) return args;
  return { ...args, members: args.members.map((member) => withOutsideFolder(member, folder)) };
}
