import type { FleetSwarmAction, FleetSwarmActionRequest, FleetSwarmActionResult } from '@/shared/types/fleet';
import { DEFAULT_WORKSPACE, listWorkspaces, normalizeWorkspaceName, runWithWorkspace } from '@/utils/workspace';
import { checkFleetRequest, fileFleetRequest, FleetRequestError } from '@/backend/services/factory/fleetControl';
import { resolveFleetsConfig } from '@/backend/services/factory/fleetsConfig';
import { loadUltrateam, pauseUltrateam, resumeUltrateam, stopUltrateam, UltrateamActionError } from '@/backend/services/ultrateam';
import { fleetJson } from './client';
import { FleetError } from './errors';
import { recordFleetEvent } from './events';
import { linkedMachineCaller } from './fleetCaller';
import { isMachineId, thisMachineId } from './identity';
import { getLink, linkName } from './links';

/**
 * Pause, resume or stop a swarm from the Fleet map (#1889, #1894), wherever it runs:
 * - an Ultrateam on this machine: the same change as `PATCH /api/ultrateam/[teamId]`, in the team's workspace;
 * - a FACTORY fleet this machine shows: filed through FACTORY's control door (`factory/fleetControl.ts`); FACTORY
 *   takes it about once a minute and has no "stop", so stop is refused with what to do instead;
 * - a swarm on another machine: its own `PATCH /api/ultrateam/[teamId]` (scope `operate`) for an Ultrateam, or its
 *   own `POST /api/fleet/swarms/[swarmId]/action` for a FACTORY fleet it shows.
 */

const ACTIONS: readonly FleetSwarmAction[] = ['pause', 'resume', 'stop'];
const TEAM_ID = /^team-[a-z0-9]+-[a-f0-9]{8}$/;
const FACTORY_FLEET = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/;
const REMOTE_TIMEOUT_MS = 30_000;
const PAUSED_WHY = 'Paused in FLUJO.';

export function validateSwarmAction(swarmId: unknown, value: unknown): { swarmId: string; request: FleetSwarmActionRequest } {
  const body = (value && typeof value === 'object' && !Array.isArray(value) ? value : {}) as Partial<Record<keyof FleetSwarmActionRequest, unknown>>;
  if (typeof swarmId !== 'string' || !(TEAM_ID.test(swarmId) || FACTORY_FLEET.test(swarmId))) {
    throw FleetError.of('INVALID_REQUEST', 'That team is not on the page Machines.', { detail: String(swarmId).slice(0, 80) });
  }
  if (!isMachineId(body.machineId)) {
    throw FleetError.of('INVALID_REQUEST', 'Say which machine runs the team (machineId).', { detail: String(body.machineId).slice(0, 80) });
  }
  if (typeof body.action !== 'string' || !(ACTIONS as readonly string[]).includes(body.action)) {
    throw FleetError.of('INVALID_REQUEST', `The action is one of: ${ACTIONS.join(', ')}.`, { detail: String(body.action).slice(0, 40) });
  }
  let workspace: string | undefined;
  if (body.workspace !== undefined) {
    try {
      if (typeof body.workspace !== 'string') throw new TypeError('not text');
      workspace = normalizeWorkspaceName(body.workspace);
    } catch {
      throw FleetError.of('INVALID_REQUEST', 'That is not a workspace name.', { detail: String(body.workspace).slice(0, 80) });
    }
  }
  return { swarmId, request: { machineId: body.machineId, action: body.action as FleetSwarmAction, ...(workspace ? { workspace } : {}) } };
}

async function teamWorkspace(teamId: string, hint?: string): Promise<string | null> {
  const names = hint ? [hint] : (await listWorkspaces()).map(workspace => workspace.name);
  if (!names.includes(DEFAULT_WORKSPACE) && !hint) names.unshift(DEFAULT_WORKSPACE);
  for (const name of names) {
    if (await runWithWorkspace(name, () => loadUltrateam(teamId))) return name;
  }
  return null;
}

async function actOnLocalTeam(teamId: string, request: FleetSwarmActionRequest): Promise<FleetSwarmActionResult> {
  const workspace = await teamWorkspace(teamId, request.workspace);
  if (!workspace) {
    throw FleetError.of('SWARM_NOT_FOUND', 'This machine has no such team.', {
      detail: request.workspace ? `${teamId} in workspace ${request.workspace}` : teamId,
      action: 'Load the page Machines again; the team may have been removed.',
    });
  }
  try {
    const changed = await runWithWorkspace(workspace, async () => {
      switch (request.action) {
        case 'pause': return pauseUltrateam(teamId, 'person');
        case 'resume': return resumeUltrateam(teamId);
        case 'stop': return stopUltrateam(teamId);
      }
    });
    const status = (changed ?? await runWithWorkspace(workspace, () => loadUltrateam(teamId)))?.status;
    return { ok: true, swarmId: teamId, machineId: request.machineId, action: request.action, ...(status ? { status } : {}) };
  } catch (error) {
    if (error instanceof UltrateamActionError) {
      throw FleetError.of(error.status === 404 ? 'SWARM_NOT_FOUND' : 'INVALID_REQUEST', 'The team did not take the change.', { detail: error.message });
    }
    throw error;
  }
}

function factoryProblem(error: FleetRequestError): FleetError {
  const detail = `${error.code}: ${error.message}`;
  switch (error.code) {
    case 'FACTORY_NOT_CONFIGURED':
    case 'FACTORY_CONFIG_INVALID':
      return FleetError.of('SWARM_NOT_FOUND', 'This FLUJO is not connected to a FACTORY server.', { detail, action: 'Connect FACTORY teams on the page Machines first.' });
    case 'CONTROL_TOKEN_MISSING':
      return FleetError.of('SCOPE_DENIED', 'This FLUJO can only show the FACTORY teams; it cannot change them.', { detail, action: 'On the page Machines, open "…", then "FACTORY connection", and add the control token.' });
    case 'FACTORY_UNAVAILABLE':
      return FleetError.of('PEER_UNREACHABLE', 'The FACTORY server does not answer.', { detail, action: 'Try again in a minute.' });
    default:
      return error.status >= 500
        ? FleetError.of('PEER_REFUSED', 'The FACTORY server refused the change.', { detail })
        : FleetError.of('INVALID_REQUEST', 'The FACTORY server refused the change.', { detail });
  }
}

async function actOnFactoryFleet(fleet: string, request: FleetSwarmActionRequest): Promise<FleetSwarmActionResult> {
  if (request.action === 'stop') {
    throw FleetError.of('INVALID_REQUEST', 'A FACTORY team cannot be stopped here.', {
      action: 'Pause it here, or retire it in FACTORY.',
    });
  }
  try {
    const checked = checkFleetRequest(request.action === 'pause' ? { fleet, kind: 'pause', why: PAUSED_WHY } : { fleet, kind: 'resume' });
    const filed = await fileFleetRequest(await resolveFleetsConfig(), checked);
    return { ok: true, swarmId: fleet, machineId: request.machineId, action: request.action, status: filed.status, factoryRequestId: filed.id };
  } catch (error) {
    if (error instanceof FleetRequestError) throw factoryProblem(error);
    throw error;
  }
}

async function actOnOtherMachine(swarmId: string, request: FleetSwarmActionRequest): Promise<FleetSwarmActionResult> {
  const link = await getLink(request.machineId);
  if (!link || link.revokedAt) throw FleetError.of('NOT_LINKED', 'That machine is not connected.', { detail: request.machineId, action: 'Connect it on the page Machines first.' });
  const json = { method: 'POST', headers: { 'content-type': 'application/json' }, timeoutMs: REMOTE_TIMEOUT_MS };
  if (TEAM_ID.test(swarmId)) {
    const query = request.workspace ? `?workspace=${encodeURIComponent(request.workspace)}` : '';
    const answer = await fleetJson<{ team?: { status?: unknown } }>(request.machineId, `/api/ultrateam/${swarmId}${query}`, {
      ...json, method: 'PATCH', body: JSON.stringify({ action: request.action }),
    });
    const status = typeof answer?.team?.status === 'string' ? answer.team.status : undefined;
    return { ok: true, swarmId, machineId: request.machineId, action: request.action, ...(status ? { status } : {}) };
  }
  const answer = await fleetJson<Partial<FleetSwarmActionResult>>(request.machineId, `/api/fleet/swarms/${encodeURIComponent(swarmId)}/action`, {
    ...json, body: JSON.stringify({ machineId: request.machineId, action: request.action }),
  });
  return {
    ok: true, swarmId, machineId: request.machineId, action: request.action,
    ...(typeof answer?.status === 'string' ? { status: answer.status } : {}),
    ...(typeof answer?.factoryRequestId === 'string' ? { factoryRequestId: answer.factoryRequestId } : {}),
  };
}

/**
 * `POST /api/fleet/swarms/[swarmId]/action`. A linked machine (scope `operate`) may change only this machine's own
 * swarms: passing the change on to a third machine with this machine's links is for the person on this machine.
 */
export async function actOnSwarm(swarmId: string, request: FleetSwarmActionRequest): Promise<FleetSwarmActionResult> {
  const here = request.machineId === await thisMachineId();
  const caller = linkedMachineCaller();
  if (!here && caller) {
    throw FleetError.of('SCOPE_DENIED', 'A connected machine can only change the teams of the machine it calls.', {
      detail: `${caller} asked to change ${swarmId} on ${request.machineId}.`,
      action: 'Ask the machine that runs the team directly, or do it on the page Machines here.',
    });
  }
  const result = !here
    ? await actOnOtherMachine(swarmId, request)
    : TEAM_ID.test(swarmId) ? await actOnLocalTeam(swarmId, request) : await actOnFactoryFleet(swarmId, request);
  const verb = { pause: 'Paused', resume: 'Resumed', stop: 'Stopped' }[request.action];
  const team = TEAM_ID.test(swarmId) ? 'a team' : `the team "${swarmId}"`;
  const link = here ? null : await getLink(request.machineId);
  recordFleetEvent({
    kind: 'swarm', ...(here ? { machineId: request.machineId } : { toMachineId: request.machineId }), swarmId,
    text: `${verb} ${team}${link ? ` on ${linkName(link)}` : ''}.`,
  });
  return result;
}
