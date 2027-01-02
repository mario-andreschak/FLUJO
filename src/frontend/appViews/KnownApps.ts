'use client';

import { useStore } from 'zustand';
import { useUpToDate } from '@/frontend/hooks/useUpToDate';
import { mcpService } from '@/frontend/services/mcp';
import { knownApps } from '@/frontend/services/mcp/knownApps';
import { appCalled, type MCPServerConfig } from '@/shared/types/mcp/mcp';

const read = async () => Array.isArray(await mcpService.loadServerConfigs());

/** Nothing is drawn. A view knows its app only by the name inside FLUJO; while there are views, this keeps known what the page Apps shows of it. */
export function KnownApps() {
  useUpToDate(['servers'], read);
  return null;
}

/** Finds the app of a view, also by a name it had before. */
export function useKnownApps(): (serverName: string) => MCPServerConfig | undefined {
  const apps = useStore(knownApps, state => state.apps);
  return serverName => appCalled(apps, serverName);
}
