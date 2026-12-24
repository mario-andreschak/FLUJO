// Which process-wide caches must forget a workspace once its name is free again.
declare global {
  var __flujo_workspace_caches: Set<Map<string, unknown>> | undefined;
}
const caches = globalThis.__flujo_workspace_caches ??= new Set();

/** `cache` is keyed with `workspaceCacheKey`, so its keys start with the workspace name. */
export function registerWorkspaceCache(cache: Map<string, unknown>): void {
  caches.add(cache);
}

/** A renamed or deleted workspace must not answer for a new one that takes its name. */
export function forgetCachedWorkspace(workspace: string): void {
  for (const cache of caches) {
    for (const key of cache.keys()) if (key.startsWith(`${workspace}\u0000`)) cache.delete(key);
  }
}
