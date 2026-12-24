import { scopedRegistry } from './serviceRegistries';

/** `null` when the app was asked and could not list its tools. */
interface ToolCount {
  generation: number;
  count: number | null;
}

declare global {
  var __mcp_tool_counts: Map<string, ToolCount> | undefined;
}

const counts = () => scopedRegistry('toolCounts', (global.__mcp_tool_counts ??= new Map<string, ToolCount>()));

export function rememberToolCount(serverName: string, generation: number, count: number | null): void {
  counts().set(serverName, { generation, count });
}

/** The tools counted on this connection of the app. */
export function currentToolCount(serverName: string, generation: number): number | null | undefined {
  const known = counts().get(serverName);
  return known?.generation === generation ? known.count : undefined;
}

/** The tools counted the last time the app ran. */
export function lastToolCount(serverName: string): number | undefined {
  return counts().get(serverName)?.count ?? undefined;
}
