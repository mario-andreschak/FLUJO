import type { MCPServerConfig, MCPStdioConfig, MCPWebSocketConfig } from '@/shared/types/mcp';
import { explicitStdioConfig, isPublishedPackageRunner } from '@/utils/mcp/explicitStdioConfig';
import { parseServerConfig } from '@/utils/mcp/parseServerConfig';

export interface ReadmeConfig {
  config: MCPServerConfig;
  /** The README had something to say about how to start the app. */
  found: boolean;
  /** The README holds an explicit mcpServers or command block. */
  foundExplicitConfig: boolean;
}

/** How a README says its app is started. What it leaves open stays as in `defaults`. */
export function configFromReadme(readme: string, defaults: MCPServerConfig, name: string): ReadmeConfig {
  const explicit = explicitStdioConfig(readme, name);
  if (explicit?.command && isPublishedPackageRunner(explicit.command, explicit.args)) {
    return {
      config: {
        ...defaults, ...explicit, name: defaults.name,
        env: { ...defaults.env, ...explicit.env },
        _installCommand: '', _buildCommand: '',
      } as MCPStdioConfig,
      found: true,
      foundExplicitConfig: true,
    };
  }
  const { config: parsed, foundExplicitConfig = false } = parseServerConfig(readme, false, name);
  if (!parsed || !Object.keys(parsed).length) return { config: defaults, found: false, foundExplicitConfig: false };
  const merged = { ...defaults, ...parsed, name: defaults.name, env: { ...defaults.env, ...parsed.env, ...explicit?.env } };
  const command = 'command' in parsed && typeof parsed.command === 'string' ? parsed.command : '';
  const config = merged.transport === 'stdio' || 'command' in parsed
    ? { ...merged, command, transport: merged.transport || 'stdio' } as MCPStdioConfig
    : { ...merged, transport: merged.transport || 'websocket', websocketUrl: 'websocketUrl' in merged ? merged.websocketUrl || '' : '' } as MCPWebSocketConfig;
  return { config, found: true, foundExplicitConfig };
}
