import { createLogger } from '@/utils/logger';
import { AppStates, scopedRegistry } from './serviceRegistries';

const log = createLogger('backend/services/mcp/toolCounts');

/** `null` when the app was asked and could not list its tools. */
interface ToolCount {
  generation: number;
  count: number | null;
}

declare global {
  var __mcp_tool_counts: Map<string, ToolCount> | undefined;
  var __mcp_counting_tools: Set<string> | undefined;
}

const counts = () => scopedRegistry('toolCounts', (global.__mcp_tool_counts ??= new AppStates<ToolCount>()));

export function rememberToolCount(serverName: string, generation: number, count: number | null): void {
  if (currentToolCount(serverName, generation) !== count) counts().set(serverName, { generation, count });
}

/** Lists the tools of an app in the background, which remembers their number. An app is asked once at a time. */
function countTools(serverName: string, generation: number, list: () => Promise<unknown>): void {
  const counting = scopedRegistry('countingTools', (global.__mcp_counting_tools ??= new Set<string>()));
  if (counting.has(serverName)) return;
  counting.add(serverName);
  void list().catch((error) => {
    log.debug(`The tools of ${serverName} could not be counted`, error);
    rememberToolCount(serverName, generation, null);
  }).finally(() => counting.delete(serverName));
}

/** The tools counted on this connection of the app. */
function currentToolCount(serverName: string, generation: number): number | null | undefined {
  const known = counts().get(serverName);
  return known?.generation === generation ? known.count : undefined;
}

/** What the page says about the tools of an app. A running app is asked in the background; the next look has their number. */
export function toolCountFor(serverName: string, status: string, generation: number, list: () => Promise<unknown>): { toolCount?: number; countingTools?: true } {
  const counted = status === 'connected' ? currentToolCount(serverName, generation) : counts().get(serverName)?.count ?? null;
  if (counted === undefined) {
    countTools(serverName, generation, list);
    return { countingTools: true };
  }
  return counted === null ? {} : { toolCount: counted };
}
