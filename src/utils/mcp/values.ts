import type { EnvVarValue, MCPServerConfig, MCPStreamableConfig } from '@/shared/types/mcp';
import { PastedSourceError } from './pastedSource';

/** Accept the persisted MCP value shape without dropping explicit secret metadata. */
export function mcpValueRecord(value: unknown, secretNames: readonly string[] = []): Record<string, EnvVarValue> {
  if (value === undefined) return {};
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new PastedSourceError('MCP environment variables and headers must be objects.');
  }
  return Object.fromEntries(Object.entries(value).map(([name, raw]) => {
    if (typeof raw === 'string') {
      return [name, secretNames.includes(name) ? { value: raw, metadata: { isSecret: true } } : raw];
    }
    if (raw && typeof raw === 'object' && typeof raw.value === 'string'
      && raw.metadata && typeof raw.metadata.isSecret === 'boolean') {
      return [name, { value: raw.value, metadata: { isSecret: raw.metadata.isSecret || secretNames.includes(name) } }];
    }
    throw new PastedSourceError('Each MCP environment variable or header must be a string or a value with boolean secret metadata.');
  }));
}

export function plainMcpValues(values?: Record<string, EnvVarValue>): Record<string, string> {
  return Object.fromEntries(Object.entries(values ?? {}).map(([name, raw]) => [name, typeof raw === 'string' ? raw : raw.value]));
}

/** An app that came without what it starts with, or without the address it answers at. */
export function missingStart(config: MCPServerConfig): 'start' | 'address' | undefined {
  if (config.transport === 'stdio') return config.command?.trim() || 'launch' in config ? undefined : 'start';
  return (config.transport === 'websocket' ? config.websocketUrl : config.serverUrl)?.trim() ? undefined : 'address';
}

/** What the app asks for, such as its key, and nobody has entered yet. */
export function missingRequiredValues(config: MCPServerConfig): string[] {
  const { headers, env, oauthTokens, oauthScopes } = config as MCPStreamableConfig;
  const given = { ...plainMcpValues(headers), ...plainMcpValues(env) };
  const signsIn = Boolean(oauthTokens || oauthScopes?.length);
  return (config.requiredValues ?? []).filter(name => !given[name]?.trim() && !(signsIn && /^authorization$/i.test(name)));
}

type McpValues = { env?: Record<string, EnvVarValue>; headers?: Record<string, EnvVarValue> };

/** The app with other variables or headers. One the person took out is no longer asked for. */
export function withMcpValues(config: MCPServerConfig, changes: McpValues): MCPServerConfig {
  const before = config as McpValues;
  const removed = new Set((['env', 'headers'] as const)
    .flatMap(place => changes[place] ? Object.keys(before[place] ?? {}).filter(name => !(name in changes[place]!)) : []));
  return {
    ...config,
    ...changes,
    ...(config.requiredValues ? { requiredValues: config.requiredValues.filter(name => !removed.has(name)) } : {}),
  } as MCPServerConfig;
}

/** Replacing a value never silently removes the registry/config's secret flag. */
export function mergeMcpValues(base: Record<string, EnvVarValue> = {}, overrides: Record<string, EnvVarValue> = {}): Record<string, EnvVarValue> {
  const merged = { ...base };
  for (const [name, value] of Object.entries(overrides)) {
    const existing = merged[name];
    merged[name] = existing && typeof existing === 'object' && existing.metadata?.isSecret
      ? { value: typeof value === 'string' ? value : value.value, metadata: { isSecret: true } }
      : value;
  }
  return merged;
}
