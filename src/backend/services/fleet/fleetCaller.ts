import { AsyncLocalStorage } from 'node:async_hooks';
import type { MCPServerConfig } from '@/shared/types/mcp';
import { shippedDescriptorForConfig } from '@/backend/services/mcp/shippedServers';

/**
 * Work a linked machine set going on this FLUJO (#1894): a call it made through the fleet link and everything that
 * call starts here, such as an agent run behind `/v1/chat/completions` or a team member's turn. While such work
 * runs, the FLUJO tool server's fleet tools are refused: they act with this machine's own links, and a linked
 * machine must never reach this machine's other machines through it.
 */

export const FLEET_TOOL_NAMES = ['fleet_machines', 'fleet_ask', 'fleet_start_team', 'fleet_team', 'fleet_power'] as const;

const host = globalThis as typeof globalThis & { __flujoFleetCaller?: AsyncLocalStorage<string> };
const callers = (): AsyncLocalStorage<string> => (host.__flujoFleetCaller ??= new AsyncLocalStorage<string>());

/** Runs `work` as work the linked machine `peerId` set going. */
export function runForLinkedMachine<T>(peerId: string, work: () => T): T {
  return callers().run(peerId, work);
}

/** The linked machine whose call set the current work going, if any. */
export function linkedMachineCaller(): string | undefined {
  return callers().getStore();
}

/** FLUJO's own tool server (the shipped `flujo` package), whatever it is called here. */
export function isBuiltInFlujoServer(config: MCPServerConfig | null | undefined): boolean {
  return Boolean(config && config.transport === 'stdio' && shippedDescriptorForConfig(config)?.packageDirectory === 'flujo');
}

/** Why a tool call is refused because a linked machine set this work going, or null when it may run. */
export function fleetToolRefusal(toolName: string, config: MCPServerConfig | null | undefined): string | null {
  const peer = linkedMachineCaller();
  if (!peer || !(FLEET_TOOL_NAMES as readonly string[]).includes(toolName) || !isBuiltInFlujoServer(config)) return null;
  return `${toolName} is off here: the linked machine ${peer} started this work, and only the person on this machine `
    + 'can reach its other machines. Ask the person to do it on this machine\'s Fleet page.';
}
