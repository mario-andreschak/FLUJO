/**
 * Spotlight service: resolves the shipped curated-server list
 * (src/shared/config/spotlightServers.ts) against the official MCP Registry
 * and caches the results in storage.
 *
 * Refreshes happen at FLUJO startup (fire-and-forget from backend init), on
 * demand via POST /api/mcp-registry/spotlight, and when somebody wants the list
 * while none of it was ever read, such as after a first start without internet.
 */
import { SPOTLIGHT_SERVERS, normalizeSpotlightSource } from '@/shared/config/spotlightServers';
import { StorageKey } from '@/shared/types/storage';
import { loadItem, saveItem } from '@/utils/storage/backend';
import {
  SpotlightCache,
  SpotlightEntry,
  firstServerFromResponse,
  spotlightRequestPath
} from '@/utils/mcp/registry';
import { REGISTRY_ORIGIN, registryGetJson } from '@/backend/utils/registryClient';
import { createLogger } from '@/utils/logger';
import {
  bindToCurrentWorkspace,
  DEFAULT_WORKSPACE,
  getCurrentWorkspace,
} from '@/utils/workspace';

const log = createLogger('backend/services/spotlight');

const FETCH_TIMEOUT_MS = 15000;
// Pause between the sequential registry calls — the registry tarpits
// aggressive clients, and the curated list is small enough that this is cheap.
const INTER_REQUEST_DELAY_MS = 250;

declare global {
  // Deduplicates concurrent refreshes (startup + a manual refresh click).
  // Global-backed for the same reason as __flujo_init_promise: in dev, route
  // bundles can instantiate this module more than once.
  var __flujo_spotlight_refresh: Promise<SpotlightCache> | undefined;
  var __flujo_spotlight_refresh_by_workspace:
    Map<string, Promise<SpotlightCache>> | undefined;
}

/** Apply shipped endpoint corrections without mutating cached registry data. */
function applySourceOverrides(cache: SpotlightCache): SpotlightCache {
  const sources = SPOTLIGHT_SERVERS.map(normalizeSpotlightSource);
  return {
    ...cache,
    entries: cache.entries.map(entry => {
      const overrides = sources.find(source => source.url === entry.url)?.remoteUrlOverrides;
      const result = entry.result;
      if (!overrides || !result?.server.remotes) return entry;
      return {
        ...entry,
        result: {
          ...result,
          server: {
            ...result.server,
            remotes: result.server.remotes.map(remote => ({
              ...remote,
              url: overrides[remote.url] ?? remote.url
            }))
          }
        }
      };
    })
  };
}

/** The cache with current shipped corrections, even before startup refresh. */
export async function loadSpotlightCache(): Promise<SpotlightCache | null> {
  const cache = await loadItem<SpotlightCache | null>(StorageKey.SPOTLIGHT_SERVERS, null);
  return cache ? applySourceOverrides(cache) : null;
}

const hasAny = ({ entries }: SpotlightCache) => entries.some(({ result }) => result);

/** The list as it was last read, or read now when there is none yet. Rejects when the registry does not answer. */
export async function readSpotlightServers(): Promise<SpotlightCache> {
  const kept = await loadSpotlightCache();
  if (kept && hasAny(kept)) return kept;
  const read = await refreshSpotlightServers();
  if (!hasAny(read)) throw new Error(read.entries.find(({ error }) => error)?.error);
  return read;
}

/**
 * Re-resolve the curated list against the registry and persist the result.
 * Per-entry failures are recorded on the entry rather than failing the run,
 * so one dead URL can't blank the whole tab.
 */
export function refreshSpotlightServers(): Promise<SpotlightCache> {
  const workspace = getCurrentWorkspace();
  const refreshes = global.__flujo_spotlight_refresh_by_workspace ??
    (global.__flujo_spotlight_refresh_by_workspace = new Map());
  const existing = workspace === DEFAULT_WORKSPACE
    ? global.__flujo_spotlight_refresh
    : refreshes.get(workspace);
  if (existing) return existing;

  const refresh = bindToCurrentWorkspace(doRefresh)();
  const guarded = refresh.finally(bindToCurrentWorkspace(() => {
    if (workspace === DEFAULT_WORKSPACE) global.__flujo_spotlight_refresh = undefined;
    else refreshes.delete(workspace);
  }));
  if (workspace === DEFAULT_WORKSPACE) {
    global.__flujo_spotlight_refresh = guarded;
  } else {
    refreshes.set(workspace, guarded);
  }
  return guarded;
}

async function doRefresh(): Promise<SpotlightCache> {
  const sources = SPOTLIGHT_SERVERS.map(normalizeSpotlightSource);
  log.info(`Refreshing spotlight servers (${sources.length} entries)`);
  const entries: SpotlightEntry[] = [];

  for (const source of sources) {
    // env defaults always come from the current shipped config — never from a
    // previous cache — so stale defaults can't survive a code update.
    const { url, env } = source;
    const requestPath = spotlightRequestPath(url);
    if (!requestPath) {
      log.warn(`Unrecognized spotlight URL format: ${url}`);
      entries.push({ url, env, error: 'Unrecognized spotlight URL format' });
      continue;
    }

    try {
      const body = await registryGetJson(new URL(REGISTRY_ORIGIN + requestPath), FETCH_TIMEOUT_MS);
      const result = firstServerFromResponse(body);
      if (result) {
        entries.push({ url, env, result });
      } else {
        log.warn(`Spotlight URL resolved to no server: ${url}`);
        entries.push({ url, env, error: 'No matching server found in the registry' });
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      log.warn(`Failed to resolve spotlight URL ${url}: ${message}`);
      entries.push({ url, env, error: message });
    }

    await new Promise(resolve => setTimeout(resolve, INTER_REQUEST_DELAY_MS));
  }

  const cache: SpotlightCache = {
    updatedAt: new Date().toISOString(),
    entries
  };

  // Keep the previous good record for entries that failed this time, so a
  // transient registry outage doesn't empty the tab until the next refresh.
  // Keep fallback records raw too, so removing a shipped correction can take
  // effect immediately without waiting for a successful registry refresh.
  const previous = await loadItem<SpotlightCache | null>(StorageKey.SPOTLIGHT_SERVERS, null);
  if (previous) {
    for (const entry of cache.entries) {
      if (!entry.result) {
        const old = previous.entries.find(e => e.url === entry.url && e.result);
        if (old?.result) {
          entry.result = old.result;
        }
      }
    }
  }

  await saveItem(StorageKey.SPOTLIGHT_SERVERS, cache);
  const resolved = cache.entries.filter(e => e.result).length;
  log.info(`Spotlight refresh complete: ${resolved}/${cache.entries.length} entries resolved`);
  return applySourceOverrides(cache);
}
