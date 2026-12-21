import { AsyncLocalStorage } from 'node:async_hooks';
import type { MCPServerConfig } from '@/shared/types/mcp';
import { shippedDescriptorForConfig } from '@/backend/services/mcp/shippedServers';

/**
 * Work a linked machine set going on this FLUJO (#1894): a call it made through the fleet link and everything that
 * call starts here, such as an agent run behind `/v1/chat/completions` or a team member's turn. While such work
 * runs, the FLUJO tool server's fleet tools are refused: they act with this machine's own links, and a linked
 * machine must never reach this machine's other machines through it.
 *
 * The mark only ever takes power away, so any request may carry it: the FLUJO tool server sends it back
 * (`FLEET_CALLER_HEADER`) on every call it makes for such work, and a tool it dispatches stays that machine's work.
 */

export const FLEET_TOOL_NAMES = ['fleet_machines', 'fleet_ask', 'fleet_start_team', 'fleet_team', 'fleet_power'] as const;

/** FLUJO tools that set up runs which start later, outside the work that planned them. */
export const PLANNING_TOOL_NAMES = ['create_planned_execution', 'update_planned_execution', 'run_planned_execution'] as const;

/** The header with which a call FLUJO makes to itself says which linked machine's work it does. */
export const FLEET_CALLER_HEADER = 'x-flujo-fleet-caller';

const MACHINE_ID = /^m_[A-Za-z0-9]{26}$/;

const host = globalThis as typeof globalThis & { __flujoFleetCaller?: AsyncLocalStorage<string | undefined> };
const callers = (): AsyncLocalStorage<string | undefined> => (host.__flujoFleetCaller ??= new AsyncLocalStorage<string | undefined>());

/** Runs `work` as work the linked machine `peerId` set going, or as this machine's own work when `peerId` is undefined. */
export function runForLinkedMachine<T>(peerId: string | undefined, work: () => T): T {
  return callers().run(peerId, work);
}

/** The linked machine whose call set the current work going, if any. */
export function linkedMachineCaller(): string | undefined {
  return callers().getStore();
}

/** The linked machine a request says it works for (`FLEET_CALLER_HEADER`), if it names one. */
export function declaredLinkedMachine(request: Pick<Request, 'headers'>): string | undefined {
  const declared = request.headers?.get?.(FLEET_CALLER_HEADER)?.trim();
  return declared && MACHINE_ID.test(declared) ? declared : undefined;
}

/** FLUJO's own tool server (the shipped `flujo` package), whatever it is called here. */
export function isBuiltInFlujoServer(config: MCPServerConfig | null | undefined): boolean {
  return Boolean(config && config.transport === 'stdio' && shippedDescriptorForConfig(config)?.packageDirectory === 'flujo');
}

/** Why a tool call is refused because a linked machine set this work going, or null when it may run. */
export function fleetToolRefusal(toolName: string, config: MCPServerConfig | null | undefined): string | null {
  const peer = linkedMachineCaller();
  if (!peer || !isBuiltInFlujoServer(config)) return null;
  if ((FLEET_TOOL_NAMES as readonly string[]).includes(toolName)) {
    return `${toolName} is off here: the linked machine ${peer} started this work, and only the person on this machine `
      + 'can reach its other machines. Ask the person to do it on this machine\'s Fleet page.';
  }
  if ((PLANNING_TOOL_NAMES as readonly string[]).includes(toolName)) {
    return `${toolName} is off here: the linked machine ${peer} started this work, and a planned run starts later as `
      + 'this machine\'s own work. Ask the person on this machine to plan it on the Automations page.';
  }
  return null;
}

/** The plain refusal of a route that acts with this machine's links, for work a linked machine started. */
export function linkedWorkRouteRefusal(): string | null {
  const peer = linkedMachineCaller();
  return peer
    ? `The linked machine ${peer} started this work, and only the person on this machine can use its Fleet. `
      + 'Ask the person to do it on this machine\'s Fleet page.'
    : null;
}
