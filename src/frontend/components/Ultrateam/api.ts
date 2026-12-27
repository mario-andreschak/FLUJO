import type { FleetMachineView, FleetOpenResult, FleetOverview } from '@/shared/types/fleet';
import type { UltrateamAction, UltrateamEvent, UltrateamEventsPage, UltrateamModelChoice, UltrateamView, UltrateamViewTask } from '@/shared/types/ultrateam';
import { OWNER_ACTION_HEADERS } from '@/frontend/utils/ownerAction';
import { answerOf } from '@/frontend/utils/request';

/**
 * The team view's calls (#1870). A team on this machine is read through `/api/ultrateam`; a team on a linked machine
 * (`place.machineId`) through this FLUJO's Fleet routes, which ask that machine (#1894). Every failure is a
 * `RequestError`.
 */

/** A machine a member can run on, as the team view names it. */
export type TeamMachine = Pick<FleetMachineView, 'machineId' | 'name'>;

/** Where a team lives: its workspace, and the linked machine that hosts it (none: this machine). */
export interface TeamPlace {
  workspace?: string;
  machineId?: string;
}

function withWorkspace(url: string, workspace?: string): string {
  if (!workspace) return url;
  return `${url}${url.includes('?') ? '&' : '?'}workspace=${encodeURIComponent(workspace)}`;
}

/** The team's own address: on this machine, or this FLUJO's Fleet route for a team on a linked machine. */
function teamUrl(teamId: string, place: TeamPlace, suffix = '', query?: URLSearchParams): string {
  const params = new URLSearchParams(query);
  if (!place.machineId) {
    const search = params.toString();
    return withWorkspace(`/api/ultrateam/${encodeURIComponent(teamId)}${suffix}${search ? `?${search}` : ''}`, place.workspace);
  }
  if (place.workspace) params.set('teamWorkspace', place.workspace);
  const search = params.toString();
  return `/api/fleet/machines/${encodeURIComponent(place.machineId)}/teams/${encodeURIComponent(teamId)}${suffix}${search ? `?${search}` : ''}`;
}

/** A team, with the machines its members can be placed on besides the team's own, as the team's machine names them. */
export interface TeamRead {
  team: UltrateamView;
  machines?: TeamMachine[];
  machinesProblem?: string;
}

export async function readTeam(teamId: string, place: TeamPlace = {}): Promise<TeamRead> {
  const response = await fetch(teamUrl(teamId, place), { cache: 'no-store' });
  return answerOf<TeamRead>(response);
}

/** One task with what was changed about it since it was given out, newest first, and with what was handed in for it: `file` whole, or all of it as far as it is short. */
export async function readTask(teamId: string, taskId: string, place: TeamPlace, file?: string): Promise<UltrateamViewTask | undefined> {
  const query = new URLSearchParams({ changesOf: taskId, ...(file === undefined ? {} : { file }) });
  const response = await fetch(teamUrl(teamId, place, '', query), { cache: 'no-store' });
  const { team } = await answerOf<TeamRead>(response);
  return [...team.tasks, ...(team.takenBack ?? [])].find((task) => task.taskId === taskId);
}

export async function readChatTeams(conversationId?: string, workspace?: string): Promise<UltrateamView[]> {
  const url = conversationId ? `/api/ultrateam?conversationId=${encodeURIComponent(conversationId)}` : '/api/ultrateam';
  const response = await fetch(withWorkspace(url, workspace), { cache: 'no-store' });
  return (await answerOf<{ teams: UltrateamView[] }>(response)).teams;
}

/** The team after the change; `task` is the task that `change-task` changed, or the new one it made from a finished one. */
export async function actOnTeam(teamId: string, action: UltrateamAction, place: TeamPlace = {}): Promise<{ team: UltrateamView; task?: string }> {
  const response = await fetch(teamUrl(teamId, place), {
    method: 'PATCH', headers: place.machineId ? OWNER_ACTION_HEADERS : { 'Content-Type': 'application/json' }, body: JSON.stringify(action),
  });
  return answerOf<{ team: UltrateamView; task?: string }>(response);
}

export async function readEventsPage(teamId: string, after: string | null, limit: number, place: TeamPlace = {}): Promise<UltrateamEventsPage> {
  const query = new URLSearchParams({ limit: String(limit) });
  if (after) query.set('after', after);
  const response = await fetch(teamUrl(teamId, place, '/events', query), { cache: 'no-store' });
  return answerOf<UltrateamEventsPage>(response);
}

/** Where to read a machine's AIs: here (no machine), a linked machine, or a machine only the team's machine reaches. */
export interface ModelSource {
  machineId?: string;
  through?: string;
}

export async function readModelChoices(source: ModelSource = {}, workspace?: string): Promise<UltrateamModelChoice[]> {
  const query = new URLSearchParams();
  if (source.machineId) query.set('machineId', source.machineId);
  if (source.machineId && source.through) query.set('through', source.through);
  const search = query.toString();
  const response = await fetch(withWorkspace(`/api/ultrateam/models${search ? `?${search}` : ''}`, workspace), { cache: 'no-store' });
  return (await answerOf<{ models: UltrateamModelChoice[] }>(response)).models;
}

/** The address of a page on another machine's FLUJO, with a one-time ticket (`POST /api/fleet/machines/[id]/open`). */
export async function openOnMachine(machineId: string, path: string): Promise<string> {
  const response = await fetch(`/api/fleet/machines/${encodeURIComponent(machineId)}/open`, {
    method: 'POST', headers: OWNER_ACTION_HEADERS, body: JSON.stringify({ path }),
  });
  return (await answerOf<FleetOpenResult>(response)).url;
}

/** The linked machines a member can run on; an empty list where this FLUJO has no Fleet yet. */
export async function readLinkedMachines(): Promise<{ thisMachineId?: string; machines: FleetMachineView[] }> {
  const response = await fetch('/api/fleet', { cache: 'no-store' });
  if (response.status === 404) return { machines: [] };
  const overview = await answerOf<FleetOverview>(response);
  return { thisMachineId: overview.thisMachine?.machineId, machines: (overview.machines ?? []).filter((machine) => !machine.isThis) };
}
