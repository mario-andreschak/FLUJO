import { useEffect, useRef } from 'react';
import { useLoaded } from '@/frontend/chat/setup/useLoaded';
import { viewsIn, type McpDiscoveredApp } from '@/frontend/components/mcp/useMcpAppsDiscovery';
import { mcpService } from '@/frontend/services/mcp';
import type { MCPPrompt, MCPResource, MCPResourceTemplate, MCPToolResponse } from '@/shared/types/mcp';

export interface Abilities {
  tools: MCPToolResponse[];
  views: McpDiscoveredApp[];
  files: MCPResource[];
  /** Files with blanks in their address. */
  patterns: MCPResourceTemplate[];
  prompts: MCPPrompt[];
  /** Why the app did not say what it can do, in its words. */
  failed?: string;
}

/** Asking wakes an app that sleeps. */
async function ask(name: string): Promise<Abilities> {
  mcpService.clearToolsCache(name);
  mcpService.clearCapabilitiesCache(name);
  const listed = await mcpService.listServerTools(name);
  const tools = listed.tools ?? [];
  if (listed.error) return { tools, views: [], files: [], patterns: [], prompts: [], failed: listed.error };
  const [{ resources, resourceTemplates, error: filesFailed }, { prompts, error: promptsFailed }] = await Promise.all([
    mcpService.listServerResources(name),
    mcpService.listServerPrompts(name),
  ]);
  const views = viewsIn(name, resources, tools);
  const isView = new Set(views.map(({ uri }) => uri));
  return {
    tools,
    views,
    files: resources.filter(({ uri }) => !isView.has(uri)),
    patterns: resourceTemplates,
    prompts,
    failed: filesFailed ?? promptsFailed,
  };
}

/** What an app can do. `version` changes when the app has news. */
export function useAbilities(name: string | null, version: string) {
  const loaded = useLoaded(ask, name);
  const { readAgain } = loaded;
  const seen = useRef(version);
  useEffect(() => {
    if (seen.current === version) return;
    seen.current = version;
    readAgain();
  }, [version, readAgain]);
  return loaded;
}
