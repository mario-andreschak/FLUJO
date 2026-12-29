import { useEffect, useRef, useState } from 'react';
import { useReading } from '@/frontend/hooks/useReading';
import { viewsIn, type McpDiscoveredApp } from '@/frontend/components/mcp/useMcpAppsDiscovery';
import { mcpService } from '@/frontend/services/mcp';
import { isToolVisibleTo } from '@/shared/utils/toolAudience';
import { appCalled, type MCPPrompt, type MCPResource, type MCPResourceTemplate, type MCPToolResponse, type NamedMcpApp } from '@/shared/types/mcp';

export interface Abilities {
  /** The ones an AI can use, as many as the list of apps says. */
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
  const all = listed.tools ?? [];
  const tools = all.filter(tool => isToolVisibleTo(tool, 'model'));
  if (listed.error) return { tools, views: [], files: [], patterns: [], prompts: [], failed: listed.error };
  const [{ resources, resourceTemplates, error: filesFailed }, { prompts, error: promptsFailed }] = await Promise.all([
    mcpService.listServerResources(name),
    mcpService.listServerPrompts(name),
  ]);
  const views = viewsIn(name, resources, all);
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

/** What an app can do. `version` changes when the app has news. While it is not asked or does not answer, what it said before stays. */
export function useAbilities(target: NamedMcpApp | string | null, version: string) {
  const app = typeof target === 'string' ? { name: target } : target;
  const name = app?.name ?? null;
  const { value, readAgain } = useReading(name, ask);
  const [last, setLast] = useState<{ name: string; value: Abilities }>();
  if (name && value && !value.failed && last?.value !== value) setLast({ name, value });
  const seen = useRef(version);
  useEffect(() => {
    if (seen.current === version) return;
    seen.current = version;
    void readAgain();
  }, [version, readAgain]);
  if (!app) return { value: last?.value, readAgain };
  if (!last || !appCalled([app], last.name)) return { value, readAgain };
  return { value: value?.failed ? { ...last.value, failed: value.failed } : value ?? last.value, readAgain };
}
