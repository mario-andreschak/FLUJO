export interface MemorySettings {
  /** Whether agents with memory keep by themselves what came up in several chats. */
  autoPromoteEnabled: boolean;
}

/** What earlier versions stored beside it no longer counts. */
export function mergeMemorySettings(stored?: Partial<MemorySettings> | null): MemorySettings {
  return { autoPromoteEnabled: stored?.autoPromoteEnabled === true };
}
