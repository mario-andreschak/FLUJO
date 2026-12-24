import { AsyncLocalStorage } from 'node:async_hooks';
import type { MCPServerConfig } from '@/shared/types/mcp';
import { shippedDescriptorForConfig } from '@/backend/services/mcp/shippedServers';
import type { FileWatch } from '@/backend/services/snapshot/toolCallFiles';

/**
 * Work a linked machine set going on this FLUJO (#1894): a call it made through the fleet link and everything that
 * call starts here, such as an agent run a Fleet model asked for or a team member's turn. While such work
 * runs, the FLUJO tool server's fleet tools are refused: they act with this machine's own links, and a linked
 * machine must never reach this machine's other machines through it.
 *
 * The mark only ever takes power away, so any request may carry it: the FLUJO tool server sends it back
 * (`FLEET_CALLER_HEADER`) on every call it makes for such work, and a tool it dispatches stays that machine's work.
 *
 * A machine whose link allows "impersonate" acts as the person, so its work keeps every tool. Its mark ends in
 * `ACTS_AS_PERSON` and only says who set the work going, for the changes that work makes here (#1926).
 */

export const FLEET_TOOL_NAMES = ['fleet_machines', 'fleet_ask', 'fleet_start_team', 'fleet_team', 'fleet_copy', 'fleet_remove', 'fleet_power'] as const;

type FleetToolName = (typeof FLEET_TOOL_NAMES)[number];

/**
 * The seconds a fleet tool may take: fleet_ask waits up to an hour for the other machine's answer (plus its own
 * minute), fleet_power as long as FLUJO works on a wake (`fleetActionLimitMs`) plus a minute, fleet_copy as long as the
 * person may take to allow keys (`LIVE_APPROVAL_WAIT_MS`) plus the copy itself. The tool server waits as long
 * (`POWER_WAIT_MS` and `COPY_WAIT_MS` in mcp-servers/flujo).
 */
export const FLEET_TOOL_SECONDS: Partial<Record<FleetToolName, number>> = { fleet_ask: 3600 + 120, fleet_copy: 3600 + 120, fleet_power: 20 * 60 };

/** A tool that waits for an outside agent, which may work for hours; Stop ends it. */
const TOOL_WITHOUT_TIME_LIMIT = 'a2a_invoke';

/**
 * The time limit of a tool call, in seconds: the agent's own limit for its tools (`toolTimeout`; none by default, and
 * 0 or less means none), raised for a tool of FLUJO's own tool server that may wait longer than that.
 */
export function toolTimeoutFor(toolName: string, config: MCPServerConfig | null | undefined, nodeTimeout: number | undefined): number | undefined {
  const isOwnTool = isBuiltInFlujoServer(config);
  if (isOwnTool && toolName === TOOL_WITHOUT_TIME_LIMIT) return 0;
  const needed = isOwnTool ? FLEET_TOOL_SECONDS[toolName as FleetToolName] : undefined;
  if (needed === undefined || nodeTimeout === undefined || nodeTimeout <= 0) return nodeTimeout;
  return Math.max(nodeTimeout, needed);
}

/** FLUJO tools that set up runs which start later, outside the work that planned them. */
export const PLANNING_TOOL_NAMES = ['create_planned_execution', 'update_planned_execution', 'run_planned_execution'] as const;

/** Tools that reach outside A2A agents using this machine's saved peers and bearer tokens. */
export const A2A_TOOL_NAMES = ['a2a_agents', 'a2a_invoke'] as const;

/** The header with which a call FLUJO makes to itself says which linked machine's work it does. */
export const FLEET_CALLER_HEADER = 'x-flujo-fleet-caller';

const ACTS_AS_PERSON = '+person';

/** A linked machine's id, with `+person` when its link lets it act as the person here. */
export const LINKED_MACHINE_MARK = /^m_[A-Za-z0-9]{26}(?:\+person)?$/;

/** One piece of work a linked machine set going. */
export interface LinkedWork {
  readonly mark: string;
  /** The project folders it works in right now (`snapshot/toolCallFiles.ts`). */
  watch?: FileWatch;
}

const host = globalThis as typeof globalThis & { __flujoFleetCaller?: AsyncLocalStorage<LinkedWork | undefined> };
const callers = (): AsyncLocalStorage<LinkedWork | undefined> => (host.__flujoFleetCaller ??= new AsyncLocalStorage<LinkedWork | undefined>());

/** Runs `work` as work a linked machine set going (its mark), or as this machine's own work when `mark` is undefined. */
export function runForLinkedMachine<T>(mark: string | undefined, work: () => T): T {
  return callers().run(mark === undefined ? undefined : { mark }, work);
}

/** The current work, when a linked machine set it going. */
export function linkedWork(): LinkedWork | undefined {
  return callers().getStore();
}

/** The mark of the current work, to hand on to work it starts elsewhere or later. */
export function linkedMachineMark(): string | undefined {
  return linkedWork()?.mark;
}

/** Goes on with a run that waited, as the work of the linked machine that set it going, whoever lets it go on. */
export function continueLinkedWork<T>(run: { linkedMachine?: string }, work: () => T): T {
  return runForLinkedMachine(run.linkedMachine ?? linkedMachineMark(), work);
}

/** The mark of a machine whose link lets it act as the person here. */
export function actingAsPerson(peerId: string): string {
  return `${peerId}${ACTS_AS_PERSON}`;
}

/** Runs `work` so that what it changes is noted as the linked machine's, also when its link lets it act as the person. */
export function asWorkOf<T>(peerId: string, work: () => T): T {
  return linkedWork() ? work() : runForLinkedMachine(actingAsPerson(peerId), work);
}

/** The machine `mark` names when its work is limited, or undefined when it acts as the person. */
export function limitedMachine(mark: string | undefined): string | undefined {
  return mark?.endsWith(ACTS_AS_PERSON) ? undefined : mark;
}

/** The linked machine whose call set the current work going, if that work is limited. */
export function linkedMachineCaller(): string | undefined {
  return limitedMachine(linkedMachineMark());
}

/** The linked machine that set the current work going, whatever its link allows. */
export function linkedMachineAtWork(): string | undefined {
  const mark = linkedMachineMark();
  return mark?.endsWith(ACTS_AS_PERSON) ? mark.slice(0, -ACTS_AS_PERSON.length) : mark;
}

/** The mark of the linked machine a request says it works for (`FLEET_CALLER_HEADER`), if it names one. */
export function declaredLinkedMachine(request: Pick<Request, 'headers'>): string | undefined {
  const declared = request.headers?.get?.(FLEET_CALLER_HEADER)?.trim();
  return declared && LINKED_MACHINE_MARK.test(declared) ? declared : undefined;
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
