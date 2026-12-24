import { AsyncLocalStorage } from 'node:async_hooks';
import { DEFAULT_TOOL_CALL_TIMEOUT_SECONDS, type MCPServerConfig } from '@/shared/types/mcp';
import { shippedDescriptorForConfig } from '@/backend/services/mcp/shippedServers';

/**
 * Work a linked machine set going on this FLUJO (#1894): a call it made through the fleet link and everything that
 * call starts here, such as an agent run a Fleet model asked for or a team member's turn. While such work
 * runs, the FLUJO tool server's fleet tools are refused: they act with this machine's own links, and a linked
 * machine must never reach this machine's other machines through it.
 *
 * The mark only ever takes power away, so any request may carry it: the FLUJO tool server sends it back
 * (`FLEET_CALLER_HEADER`) on every call it makes for such work, and a tool it dispatches stays that machine's work.
 */

export const FLEET_TOOL_NAMES = ['fleet_machines', 'fleet_ask', 'fleet_start_team', 'fleet_team', 'fleet_power'] as const;

type FleetToolName = (typeof FLEET_TOOL_NAMES)[number];

/**
 * The seconds a fleet tool may take: fleet_ask waits up to an hour for the other machine's answer (plus its own
 * minute), fleet_power as long as FLUJO works on a wake (`fleetActionLimitMs`) plus a minute. The tool server waits
 * as long (`POWER_WAIT_MS` in mcp-servers/flujo).
 */
export const FLEET_TOOL_SECONDS: Partial<Record<FleetToolName, number>> = { fleet_ask: 3600 + 120, fleet_power: 20 * 60 };

/** A tool that waits for an outside agent, which may work for hours; Stop ends it. */
const TOOL_WITHOUT_TIME_LIMIT = 'a2a_invoke';

/**
 * The time limit of a tool call, in seconds: the agent's own limit for its tools (`toolTimeout`, default 5 minutes,
 * 0 or less for none), raised for a tool of FLUJO's own tool server that may wait longer than that.
 */
export function toolTimeoutFor(toolName: string, config: MCPServerConfig | null | undefined, nodeTimeout: number | undefined): number | undefined {
  const isOwnTool = isBuiltInFlujoServer(config);
  if (isOwnTool && toolName === TOOL_WITHOUT_TIME_LIMIT) return 0;
  const needed = isOwnTool ? FLEET_TOOL_SECONDS[toolName as FleetToolName] : undefined;
  if (needed === undefined || (nodeTimeout !== undefined && nodeTimeout <= 0)) return nodeTimeout;
  return Math.max(nodeTimeout ?? DEFAULT_TOOL_CALL_TIMEOUT_SECONDS, needed);
}

/** FLUJO tools that set up runs which start later, outside the work that planned them. */
export const PLANNING_TOOL_NAMES = ['create_planned_execution', 'update_planned_execution', 'run_planned_execution'] as const;

/** Tools that reach outside A2A agents using this machine's saved peers and bearer tokens. */
export const A2A_TOOL_NAMES = ['a2a_agents', 'a2a_invoke'] as const;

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
  if ((A2A_TOOL_NAMES as readonly string[]).includes(toolName)) {
    return `${toolName} is off here: the linked machine ${peer} started this work, and only the person on this machine `
      + 'can reach its outside A2A agents. Ask the person to do it on this machine.';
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
