import type { FleetSwarmMemberState, FleetSwarmMemberSummary, FleetSwarmSummary } from '@/shared/types/fleet';
import type { FactoryFleet, FactoryFleetMemberState } from '@/shared/types/factoryFleets';
import type { UltrateamView, UltrateamViewMemberState } from '@/shared/types/ultrateam';
import { createLogger } from '@/utils/logger';
import { DEFAULT_WORKSPACE, listWorkspaces, runWithWorkspace } from '@/utils/workspace';
import { listUltrateams, viewUltrateam } from '@/backend/services/ultrateam';
import { resolveFleetsConfig } from '@/backend/services/factory/fleetsConfig';
import { readFactoryFleets } from '@/backend/services/factory/fleetsSnapshot';
import { fleetProblem } from './errors';
import { recordFleetEvent } from './events';

/**
 * Owner: #1889 (swarms across machines). The swarms this machine hosts, for the Fleet map: its Ultrateams (in
 * every workspace; finished ones from the last day) and, when a FACTORY fleet server is set up, its cloud fleets.
 * A part that cannot be read is left out and named in the fleet's events; the rest is still answered.
 */

const log = createLogger('backend/services/fleet/swarms');

/** Finished, stopped or failed teams stay on the map this long. */
const ENDED_SHOWN_MS = 24 * 60 * 60_000;
/** FACTORY's fleet server is asked with this bound, so the map never waits on it for long. */
const FACTORY_WAIT_MS = 10_000;
/** The same FACTORY problem is named in the fleet's events at most this often (the map asks every few seconds). */
const PROBLEM_REPEAT_MS = 10 * 60_000;

const noted = globalThis as typeof globalThis & { __flujoFleetSwarmProblem?: { detail: string; at: number } };

export interface ListFleetSwarmsOptions {
  /** This machine's id; every swarm here is hosted by it. */
  machineId?: string;
  now?: number;
}

const ULTRATEAM_STATE: Record<UltrateamViewMemberState, FleetSwarmMemberState> = {
  working: 'working', waiting: 'waiting', done: 'done', stopped: 'stopped', failed: 'failed', retired: 'stopped',
};

const FACTORY_STATE: Record<FactoryFleetMemberState, FleetSwarmMemberState> = {
  working: 'working', waiting: 'waiting', starting: 'waiting', broken: 'failed', asleep: 'idle',
};

function ultrateamSummary(view: UltrateamView, machineId: string, workspace: string, updatedAt: number): FleetSwarmSummary {
  const counts = { open: 0, working: 0, review: 0, done: 0 };
  for (const task of view.tasks) counts[task.column === 'todo' ? 'open' : task.column === 'doing' ? 'working' : task.column]++;
  const members: FleetSwarmMemberSummary[] = view.members.filter((member) => member.state !== 'retired').map((member) => {
    const task = view.tasks.find((candidate) => candidate.assignee === member.name && candidate.column === 'doing')
      ?? view.tasks.find((candidate) => candidate.assignee === member.name && candidate.column !== 'done');
    return {
      name: member.name, role: member.role,
      state: view.status === 'paused' && ['working', 'waiting'].includes(member.state) ? 'paused' : ULTRATEAM_STATE[member.state],
      ...(member.model ? { model: member.model } : {}), ...(member.effort ? { effort: member.effort } : {}),
      machineId: member.machineId ?? machineId,
      ...(task ? { currentTask: task.title } : {}), ...(member.lastError ? { lastError: member.lastError } : {}),
    };
  });
  return {
    swarmId: view.teamId, kind: 'ultrateam', machineId, title: view.title ?? view.goal.split('\n')[0].slice(0, 120), status: view.status,
    members, tasks: counts, conversationId: view.conversationId, updatedAt: new Date(updatedAt).toISOString(),
    ...(workspace !== DEFAULT_WORKSPACE ? { workspace } : {}),
  };
}

function factorySummary(fleet: FactoryFleet, machineId: string): FleetSwarmSummary {
  const counts = fleet.board.counts;
  return {
    swarmId: fleet.fleetId, kind: 'factory-fleet', machineId, title: fleet.fleet.goal ?? fleet.fleetId, status: fleet.state,
    members: fleet.members.map((member) => ({
      name: member.name, role: member.role, state: FACTORY_STATE[member.state] ?? 'unknown',
      ...(fleet.fleet.model ? { model: fleet.fleet.model } : {}), ...(fleet.fleet.reasoningEffort ? { effort: fleet.fleet.reasoningEffort } : {}),
      ...(member.task ? { currentTask: member.task } : {}), ...(member.problem ? { lastError: member.problem } : {}),
    })),
    tasks: { open: counts.todo ?? 0, working: counts.doing ?? 0, review: counts.review ?? 0, done: counts.done ?? 0 },
    updatedAt: fleet.observedAt,
  };
}

async function workspaceTeams(workspace: string, machineId: string, now: number): Promise<FleetSwarmSummary[]> {
  return runWithWorkspace(workspace, async () => {
    const summaries: FleetSwarmSummary[] = [];
    for (const record of await listUltrateams()) {
      const ended = !['working', 'paused'].includes(record.status);
      if (ended && now - (record.finishedAt ?? record.updatedAt) > ENDED_SHOWN_MS) continue;
      try {
        summaries.push(ultrateamSummary(await viewUltrateam(record), machineId, workspace, record.updatedAt));
      } catch (error) {
        log.warn('A team\'s board could not be read; the team is left off the fleet map this time', { workspace, teamId: record.teamId, error });
      }
    }
    return summaries;
  });
}

async function factoryFleets(machineId: string): Promise<FleetSwarmSummary[]> {
  const config = await resolveFleetsConfig();
  if (!config) return [];
  const signal = AbortSignal.timeout(FACTORY_WAIT_MS);
  const fetcher: typeof fetch = (input, init) => fetch(input, { ...init, signal });
  const fleets = await readFactoryFleets(config, fetcher);
  return fleets.fleets.map((fleet) => factorySummary(fleet, machineId));
}

export async function listFleetSwarms(options: ListFleetSwarmsOptions = {}): Promise<FleetSwarmSummary[]> {
  const machineId = options.machineId ?? 'this-machine';
  const now = options.now ?? Date.now();
  let workspaces: string[];
  try {
    workspaces = (await listWorkspaces()).map((workspace) => workspace.name);
  } catch (error) {
    log.warn('Could not list the workspaces; only the default workspace\'s teams are shown', { error });
    workspaces = [DEFAULT_WORKSPACE];
  }
  const swarms: FleetSwarmSummary[] = [];
  for (const workspace of workspaces) {
    try {
      swarms.push(...await workspaceTeams(workspace, machineId, now));
    } catch (error) {
      log.warn('The teams of a workspace could not be read', { workspace, error });
    }
  }
  try {
    swarms.push(...await factoryFleets(machineId));
    noted.__flujoFleetSwarmProblem = undefined;
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    const last = noted.__flujoFleetSwarmProblem;
    if (!last || last.detail !== detail || now - last.at > PROBLEM_REPEAT_MS) {
      noted.__flujoFleetSwarmProblem = { detail, at: now };
      log.warn('The FACTORY fleets could not be read; the map shows this machine\'s teams only', { error });
      recordFleetEvent({
        kind: 'problem', machineId, text: 'The FACTORY fleets could not be read.',
        problem: fleetProblem('PEER_UNREACHABLE', 'The FACTORY fleets could not be read.', { detail, action: 'Check the fleet address and token on the Waves page.' }),
      });
    }
  }
  return swarms;
}
