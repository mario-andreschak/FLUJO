export const STORAGE_KINDS = [
  'chats', 'results', 'agentMemory', 'helpers', 'automations', 'statistics', 'versions', 'apps', 'other',
] as const;
export type StorageKind = typeof STORAGE_KINDS[number];

export interface StorageUsage {
  /** Bytes per kind of the workspace, largest first. */
  kinds: Array<{ kind: StorageKind; bytes: number }>;
  disk: { free: number; total: number; short: boolean };
}

export interface TidyResult {
  removed: number;
  freedBytes: number;
}

/** Removes one record of a deleted chat and remembers the chat when that did not work. */
export type RemoveChatRecord = (conversationId: string, removal: () => Promise<void>) => Promise<void>;
