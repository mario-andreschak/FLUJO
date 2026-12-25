import { createLogger } from '@/utils/logger';
import { inTurn } from '@/utils/shortTurn';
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

export function moveToolCount(from: string, to: string): void {
  const count = counts().get(from);
  counts().delete(from);
  if (count) counts().set(to, count);
}

/** Lists the tools of an app in the background, which remembers their number. An app is asked once at a time. */
function countTools(serverName: string, generation: number, list: () => Promise<unknown>): void {
  const counting = scopedRegistry('countingTools', (global.__mcp_counting_tools ??= new Set<string>()));
  if (counting.has(serverName)) return;
  counting.add(serverName);
  void inTurn(list).catch((error) => {
    log.debug(`The tools of ${serverName} could not be counted`, error);
    rememberToolCount(serverName, generation, null);
  }).finally(() => counting.delete(serverName));
}

/** The tools counted on this connection of the app. */
function currentToolCount(serverName: string, generation: number): number | null | undefined {
  const known = counts().get(serverName);
  return known?.generation === generation ? known.count : undefined;
}

/** The number of tools of an app. Those of a running app are counted in the background; the next look has them. */
export function toolCountOf(
  serverName: string,
  isRunning: boolean,
  generation: number,
  list: () => Promise<unknown>,
): { toolCount?: number; countingTools?: true } {
  const known = isRunning ? currentToolCount(serverName, generation) : counts().get(serverName)?.count;
  if (typeof known === 'number') return { toolCount: known };
  if (!isRunning || known === null) return {};
  countTools(serverName, generation, list);
  return { countingTools: true };
}
