import { v4 as uuid } from 'uuid';
import { mcpService } from '@/frontend/services/mcp';
import { serverNow } from '@/frontend/services/serverClock';
import { RequestError } from '@/frontend/utils/request';
import type { MCPToolResponse } from '@/shared/types/mcp';
import { inWords } from '@/frontend/components/mcp/useMcpAppsDiscovery';
import { shippedViewOf } from '@/frontend/utils/shippedApps';
import { extractUiResourceUri } from '@/shared/utils/mcpApps';
import { isToolVisibleTo } from '@/shared/utils/toolAudience';
import { appViews, changeView, viewOf, type AppView, type Ask } from './views';

/** It changes nothing, so its answer can be fetched as often as somebody looks. */
const onlyReads = ({ annotations }: MCPToolResponse): boolean => annotations?.readOnlyHint === true;

export const needsWords = ({ inputSchema: { required } }: MCPToolResponse): boolean => (required?.length ?? 0) > 0;

export const hasFields = ({ inputSchema: { properties } }: MCPToolResponse): boolean => Object.keys(properties ?? {}).length > 0;

export const nameOfTool = ({ name, title, annotations }: MCPToolResponse): string => title ?? annotations?.title ?? inWords(name);

/** What a view shows when nobody says more: an answer that needs no words comes before one that does. */
export function usualTool(tools: readonly MCPToolResponse[]): MCPToolResponse | undefined {
  const reading = tools.filter(onlyReads);
  return reading.find(tool => !needsWords(tool)) ?? reading[0];
}

/** The tools whose answers this view shows. */
export async function toolsOf({ serverName, uri }: Pick<AppView, 'serverName' | 'uri'>): Promise<MCPToolResponse[]> {
  const { tools, error } = await mcpService.listServerTools(serverName);
  if (error) throw new Error(error);
  return tools.filter(({ _meta }) => extractUiResourceUri(_meta) === uri);
}

/**
 * What a person can have a view show. Some tools are there for the view alone, and the views that come with FLUJO have
 * buttons of their own for all they can do.
 */
export const offeredBy = (view: Pick<AppView, 'serverName' | 'uri'>, tools: readonly MCPToolResponse[]): MCPToolResponse[] =>
  shippedViewOf(view) ? [] : tools.filter(tool => isToolVisibleTo(tool, 'model'));

/** Begins some work for a view. It ends when the view is closed or is asked for something else. */
function beginWork(id: string): { signal: AbortSignal; says: (words?: string) => void; end: (change: Partial<AppView>) => void } {
  const callId = uuid();
  const work = new AbortController();
  const isWanted = () => viewOf(id)?.working?.callId === callId;
  changeView(id, { working: { callId } });
  const stopWatching = appViews.subscribe(() => {
    if (isWanted()) return;
    stopWatching();
    work.abort();
  });
  return {
    signal: work.signal,
    says: says => { if (isWanted()) changeView(id, { working: { callId, says } }); },
    end: change => {
      stopWatching();
      if (isWanted()) changeView(id, { working: undefined, waits: false, ...change });
    },
  };
}

/** Calls a tool, and the view shows its answer. A view that is open goes on until the answer is there. */
export async function ask(id: string, tool: MCPToolResponse, args: Ask['args'] = {}): Promise<void> {
  const view = viewOf(id);
  if (!view) return;
  const { name: toolName } = tool;
  const { signal, says, end } = beginWork(id);
  const { success, data, ...why } = await mcpService.callTool(view.serverName, toolName, args, undefined, signal, ({ message }) => says(message));
  if (!success) return end({ failure: new RequestError(why, why.statusCode ?? 500).message });
  return end({
    shown: { callId: uuid(), toolName, args: JSON.stringify(args), content: JSON.stringify(data) },
    ask: onlyReads(tool) ? { toolName, args } : undefined,
    result: undefined,
    since: serverNow(),
    news: undefined,
    failure: undefined,
  });
}

/** Fetches again what the view shows. A tool that is gone by now, or does more than read, is not called. */
export async function askAgain(id: string): Promise<void> {
  const view = viewOf(id);
  if (!view?.ask) return;
  const { toolName, args } = view.ask;
  const { signal, end } = beginWork(id);
  try {
    const tool = (await toolsOf(view)).find(one => one.name === toolName && onlyReads(one));
    if (signal.aborted) return;
    if (tool) await ask(id, tool, args);
    else end({ ask: undefined });
  } catch (cause) {
    end({ failure: cause instanceof Error ? cause.message : String(cause) });
  }
}
