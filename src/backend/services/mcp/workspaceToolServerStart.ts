import { DEFAULT_WORKSPACE, getCurrentWorkspace } from '@/utils/workspace';

/**
 * Which workspaces start their tool servers with FLUJO.
 *
 * FLUJO starts every workspace at boot so its schedules, webhooks and Personas
 * run without anyone opening it. Starting every workspace's tool servers too
 * cost each workspace 200 to 300 MB, so 25 test or swarm workspaces held about
 * 7 GB while nobody used them. So only the default workspace starts its tool
 * servers with FLUJO. Another workspace starts its always-on servers at boot,
 * the rest the first time a person opens it, and each one on its first use by a
 * flow before that (MCP calls connect a stopped server).
 */

declare global {
  var __flujo_tool_servers_on_first_use: Set<string> | undefined;
}

function waiting(): Set<string> {
  return (global.__flujo_tool_servers_on_first_use ??= new Set());
}

/** Boot: every workspace except the default one starts its tool servers on first use. */
export function startToolServersOnFirstUse(workspaces: string[]): void {
  for (const workspace of workspaces) {
    if (workspace !== DEFAULT_WORKSPACE) waiting().add(workspace);
  }
}

/** Whether the current workspace's tool servers wait for first use. */
export function toolServersWaitForFirstUse(): boolean {
  return waiting().has(getCurrentWorkspace());
}

/** A person opened the current workspace: start its tool servers now, once. */
export async function startToolServersOfOpenedWorkspace(start: () => Promise<void>): Promise<void> {
  if (!waiting().delete(getCurrentWorkspace())) return;
  await start();
}
