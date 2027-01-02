'use client';

import { useMemo, useRef, useState } from 'react';
import { useUpToDate } from '@/frontend/hooks/useUpToDate';
import { mcpService } from '@/frontend/services/mcp';
import type { MCPResource, MCPServerConfig, MCPToolResponse } from '@/shared/types/mcp';
import { extractUiResourceUri, isMcpAppMimeType, isUiResourceUri } from '@/shared/utils/mcpApps';
import { mcpAppsEnabled } from '@/shared/utils/mcpClientFeatures';

export interface McpDiscoveredApp {
  serverName: string;
  uri: string;
  name: string;
  description?: string;
  /** The tools whose answers it shows. */
  tools: MCPToolResponse[];
}

/** What an app said about its views. */
interface Answer {
  views: McpDiscoveredApp[];
  /** Why it could not say it. */
  error?: string;
}

export interface AppWithViews extends Answer {
  /** The app as it is installed, for lists that show more of it. */
  config: MCPServerConfig;
}

/** Some apps name things only for programs: "file_browser" is "File browser". */
export const inWords = (name: string): string =>
  /^[\w-]*[_-][\w-]*$/.test(name) ? name.replace(/[-_]+/g, ' ').trim().replace(/^./, letter => letter.toUpperCase()) : name;

export const appNameFromUri = (uri: string): string => {
  const tail = uri.replace(/^ui:\/\//i, '').split('/').filter(Boolean).at(-1);
  if (!tail) return uri;
  try {
    return decodeURIComponent(tail).replace(/[-_]+/g, ' ').replace(/\b\w/g, (letter) => letter.toUpperCase());
  } catch {
    return tail.replace(/[-_]+/g, ' ').replace(/\b\w/g, (letter) => letter.toUpperCase());
  }
};

/** The views an app publishes, as its files and its tools name them. */
export function viewsIn(serverName: string, resources: readonly MCPResource[], tools: readonly MCPToolResponse[]): McpDiscoveredApp[] {
  const toolsByResource = new Map<string, MCPToolResponse[]>();
  for (const tool of tools) {
    const uri = extractUiResourceUri(tool?._meta);
    if (!uri || typeof tool?.name !== 'string' || !tool.name.trim()) continue;
    const linked = toolsByResource.get(uri) || [];
    // A server may advertise the same tool twice (paging/duplicates).
    if (!linked.some(({ name }) => name === tool.name)) linked.push(tool);
    toolsByResource.set(uri, linked);
  }

  const appsByUri = new Map<string, McpDiscoveredApp>();
  for (const resource of resources) {
    if (!isUiResourceUri(resource?.uri) || !isMcpAppMimeType(resource?.mimeType)) continue;
    const title = typeof resource.title === 'string' && resource.title.trim()
      ? resource.title.trim()
      : typeof resource.name === 'string' && resource.name.trim()
        ? inWords(resource.name.trim())
        : resource.uri;
    // Keyed by URI, so a resource listed twice yields a single app.
    appsByUri.set(resource.uri, {
      serverName,
      uri: resource.uri,
      name: title,
      description: typeof resource.description === 'string' && resource.description.trim()
        ? resource.description.trim()
        : undefined,
      tools: toolsByResource.get(resource.uri) ?? [],
    });
  }

  // MCP Apps are primarily discovered through tool metadata, and the
  // extension explicitly permits servers to omit UI-only resources from
  // resources/list. Include those linked URIs as launchable candidates;
  // McpAppFrame still performs the authoritative resources/read MIME,
  // URI, CSP, and HTML validation before anything is rendered.
  for (const [uri, linked] of toolsByResource) {
    if (appsByUri.has(uri)) continue;
    appsByUri.set(uri, {
      serverName,
      uri,
      name: appNameFromUri(uri),
      tools: linked,
    });
  }
  return Array.from(appsByUri.values());
}

async function askForViews(name: string): Promise<Answer> {
  const [files, { tools, error }] = await Promise.all([mcpService.listServerResources(name), mcpService.listServerTools(name)]);
  const views = viewsIn(name, files.resources, tools);
  return { views, error: views.length === 0 ? files.error ?? error : undefined };
}

/**
 * The views of all apps, beginning with the first that answers. An app that is added or changed meanwhile is asked by itself,
 * and one that did not answer is asked again when it is connected.
 */
export function useMcpAppsDiscovery() {
  const [apps, setApps] = useState<readonly MCPServerConfig[]>();
  const [answers, setAnswers] = useState<ReadonlyMap<string, Answer>>(new Map());
  const [error, setError] = useState<string>();
  const [refreshing, setRefreshing] = useState(false);
  /** With which settings each was asked last. */
  const asked = useRef(new Map<string, string>());
  /** Connected, and still without an answer. Asking connects an app anew, so these rest until something else did. */
  const mute = useRef(new Set<string>());

  const ask = async (app: MCPServerConfig): Promise<void> => {
    const { name } = app;
    const settings = JSON.stringify(app);
    if (asked.current.has(name)) {
      mcpService.clearToolsCache(name);
      mcpService.clearCapabilitiesCache(name);
    }
    asked.current.set(name, settings);
    const answer = await askForViews(name);
    if (asked.current.get(name) !== settings) return;
    if (answer.error === undefined) mute.current.delete(name);
    setAnswers(before => new Map(before).set(name, answer));
  };

  /** Asks those that are new or were changed, or all of them. Nothing when it cannot be read which apps there are. */
  const look = async (asksAll: boolean): Promise<Promise<void>[] | undefined> => {
    const found = await mcpService.loadServerConfigs();
    if (!Array.isArray(found)) {
      setError(found.error);
      return undefined;
    }
    const offering = found.filter(app => app.disabled !== true && mcpAppsEnabled(app));
    setError(undefined);
    setApps(offering);
    return offering.filter(app => asksAll || asked.current.get(app.name) !== JSON.stringify(app)).map(ask);
  };
  useUpToDate(['servers'], async () => await look(false) !== undefined);

  const servers = useMemo(() => (apps ?? []).flatMap((config): AppWithViews[] => {
    const answer = answers.get(config.name);
    return answer && (answer.views.length > 0 || answer.error !== undefined) ? [{ config, ...answer }] : [];
  }), [apps, answers]);

  const silent = servers.flatMap(({ config, error: reason }) => reason === undefined ? [] : config);
  useUpToDate(['connections'], async () => {
    const statuses = await mcpService.loadStatuses();
    if (!statuses) return false;
    const back: MCPServerConfig[] = [];
    for (const app of silent) {
      if (statuses[app.name]?.status !== 'connected') mute.current.delete(app.name);
      else if (!mute.current.has(app.name)) {
        mute.current.add(app.name);
        back.push(app);
      }
    }
    await Promise.all(back.map(ask));
    return true;
  }, { enabled: silent.length > 0, of: silent.map(({ name }) => name).join('\n') });

  const refresh = async (): Promise<void> => {
    setRefreshing(true);
    await Promise.all(await look(true) ?? []);
    setRefreshing(false);
  };

  return {
    servers,
    loading: apps ? apps.some(({ name }) => !answers.has(name)) : error === undefined,
    refreshing,
    /** Why it cannot be read which apps there are. */
    error,
    refresh,
  };
}
