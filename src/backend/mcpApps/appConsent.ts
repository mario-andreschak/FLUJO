import { StorageKey } from '@/shared/types/storage';
import { inItemTurn, loadItem } from '@/utils/storage/backend';
import { SHIPPED_MCP_SERVERS } from '@/backend/services/mcp/shippedServers';
import type { MCPServerConfig } from '@/shared/types/mcp';
import type { Settings } from '@/shared/types/storage';

export type McpAppConsentDecision = 'allow-once' | 'allow-always' | 'deny-always';
export type McpAppConsentStatus = 'internal' | 'granted' | 'prompt' | 'denied';

export interface McpAppConsentRecord {
  decision: McpAppConsentDecision;
  grantedFor?: string;
  updatedAt: number;
}

export interface McpAppConsentEntry extends McpAppConsentRecord {
  serverName: string;
  uri: string;
}

type McpAppConsentStore = Record<string, McpAppConsentRecord>;

const CONSENT_DECISIONS: ReadonlySet<string> = new Set<McpAppConsentDecision>([
  'allow-once',
  'allow-always',
  'deny-always',
]);
const shippedPackageIds = new Set(SHIPPED_MCP_SERVERS.map((server) => server.packageId));

/**
 * Always hand back a brand-new object. A shared module-level constant would be
 * mutated by `setMcpAppConsent` and would then leak those grants into every
 * later missing/malformed read, silently turning a fail-closed path into a
 * fail-open one.
 */
function emptyStore(): McpAppConsentStore {
  return {};
}

function isConsentRecord(value: unknown): value is McpAppConsentRecord {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const record = value as Partial<McpAppConsentRecord>;
  return typeof record.decision === 'string'
    && CONSENT_DECISIONS.has(record.decision)
    && (record.grantedFor === undefined || typeof record.grantedFor === 'string');
}

export function mcpAppConsentKey(serverName: string, uri: string): string {
  return `${serverName}::${uri}`;
}

/**
 * Per-app consent is the optional click-to-display policy. With that policy
 * disabled, the server's enableMcpApps switch is the complete render grant.
 */
export async function isMcpAppConsentRequired(): Promise<boolean> {
  const settings = await loadItem<Settings | null>(StorageKey.SPEECH_SETTINGS, null);
  return settings?.mcp?.requireAppLaunchClick === true;
}

export function isInternalMcpAppServer(config: MCPServerConfig | undefined): boolean {
  return config?.source?.type === 'marketplace'
    && typeof config.source.id === 'string'
    && shippedPackageIds.has(config.source.id);
}

async function loadStore(): Promise<McpAppConsentStore> {
  const stored = await loadItem<unknown>(StorageKey.MCP_APP_CONSENT, null);
  if (!stored || typeof stored !== 'object' || Array.isArray(stored)) return emptyStore();

  // Copy into a fresh store so callers can never mutate persisted/default state
  // by reference, and drop entries that are not well-formed consent records.
  const store = emptyStore();
  for (const [key, value] of Object.entries(stored as Record<string, unknown>)) {
    if (!isConsentRecord(value)) continue;
    store[key] = {
      decision: value.decision,
      ...(typeof value.grantedFor === 'string' ? { grantedFor: value.grantedFor } : {}),
      updatedAt: typeof value.updatedAt === 'number' ? value.updatedAt : 0,
    };
  }
  return store;
}

export async function getMcpAppConsent(
  config: MCPServerConfig | undefined,
  serverName: string,
  uri: string,
  conversationId?: string,
): Promise<McpAppConsentStatus> {
  if (isInternalMcpAppServer(config)) return 'internal';
  const record = (await loadStore())[mcpAppConsentKey(serverName, uri)];
  if (!record) return 'prompt';
  if (record.decision === 'deny-always') return 'denied';
  if (record.decision === 'allow-always') return 'granted';
  return record.decision === 'allow-once' && record.grantedFor === conversationId
    ? 'granted'
    : 'prompt';
}

/** Resolve the consent status that should actually gate rendering. */
export async function getEffectiveMcpAppConsent(
  config: MCPServerConfig | undefined,
  serverName: string,
  uri: string,
  conversationId?: string,
): Promise<McpAppConsentStatus> {
  if (!await isMcpAppConsentRequired()) {
    return isInternalMcpAppServer(config) ? 'internal' : 'granted';
  }
  return getMcpAppConsent(config, serverName, uri, conversationId);
}

/** Records shown by the Settings consent manager. */
export async function listMcpAppConsents(): Promise<McpAppConsentEntry[]> {
  const store = await loadStore();
  return Object.entries(store)
    .flatMap(([key, record]) => {
      const separator = key.indexOf('::');
      if (separator <= 0 || separator >= key.length - 2) return [];
      return [{
        serverName: key.slice(0, separator),
        uri: key.slice(separator + 2),
        ...record,
      }];
    })
    .sort((left, right) => right.updatedAt - left.updatedAt);
}

const changeStore = (change: (store: McpAppConsentStore) => void): Promise<void> => inItemTurn(StorageKey.MCP_APP_CONSENT, async (save) => {
  const store = await loadStore();
  change(store);
  await save(store);
});

export async function setMcpAppConsent(
  serverName: string,
  uri: string,
  decision: McpAppConsentDecision,
  conversationId?: string,
): Promise<void> {
  await changeStore((store) => {
    store[mcpAppConsentKey(serverName, uri)] = {
      decision,
      ...(decision === 'allow-once' && conversationId ? { grantedFor: conversationId } : {}),
      updatedAt: Date.now(),
    };
  });
}

export async function clearMcpAppConsent(serverName: string, uri: string): Promise<void> {
  await changeStore((store) => { delete store[mcpAppConsentKey(serverName, uri)]; });
}

export async function renameAppInConsents(from: string, to: string): Promise<void> {
  const given = (await listMcpAppConsents()).filter(({ serverName }) => serverName === from);
  if (given.length === 0) return;
  await changeStore((store) => {
    for (const { uri } of given) {
      const decided = store[mcpAppConsentKey(from, uri)];
      if (decided) store[mcpAppConsentKey(to, uri)] = decided;
      delete store[mcpAppConsentKey(from, uri)];
    }
  });
}
