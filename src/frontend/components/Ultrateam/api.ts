import type { FleetMachineView, FleetOpenResult, FleetOverview } from '@/shared/types/fleet';
import type { UltrateamAction, UltrateamEvent, UltrateamEventsPage, UltrateamModelChoice, UltrateamTaskChange, UltrateamView } from '@/shared/types/ultrateam';
import { OWNER_ACTION_HEADERS } from '@/frontend/utils/ownerAction';

/**
 * The team view's calls (#1870). A team on this machine is read through `/api/ultrateam`; a team on a linked machine
 * (`place.machineId`) through this FLUJO's Fleet routes, which ask that machine (#1894). Every failure is thrown with
 * the server's own words.
 */

/** A machine a member can run on, as the team view names it. */
export type TeamMachine = Pick<FleetMachineView, 'machineId' | 'name'>;

/** Where a team lives: its workspace, and the linked machine that hosts it (none: this machine). */
export interface TeamPlace {
  workspace?: string;
  machineId?: string;
}

/** A request the server answered with a problem; the message is the server's own words. */
export class UltrateamRequestError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
    this.name = 'UltrateamRequestError';
  }
}

function withWorkspace(url: string, workspace?: string): string {
  if (!workspace) return url;
  return `${url}${url.includes('?') ? '&' : '?'}workspace=${encodeURIComponent(workspace)}`;
}

async function answer<T>(response: Response): Promise<T> {
  if (response.ok) return await response.json() as T;
  const body = await response.json().catch(() => null) as { error?: string; problem?: { message?: string; detail?: string; action?: string } } | null;
  const problem = body?.problem;
  const message = problem?.message
    ? [problem.message, problem.detail ? `(${problem.detail})` : '', problem.action ?? ''].filter(Boolean).join(' ')
    : body?.error ?? `HTTP ${response.status}`;
  throw new UltrateamRequestError(message, response.status);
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
  return answer<TeamRead>(response);
}

/** What was changed about one task since it was given out, newest first. */
export async function readTaskChanges(teamId: string, taskId: string, place: TeamPlace): Promise<UltrateamTaskChange[]> {
  const response = await fetch(teamUrl(teamId, place, '', new URLSearchParams({ changesOf: taskId })), { cache: 'no-store' });
  const { team } = await answer<TeamRead>(response);
  return [...team.tasks, ...(team.takenBack ?? [])].find((task) => task.taskId === taskId)?.changes ?? [];
}

export async function readChatTeams(conversationId?: string, workspace?: string): Promise<UltrateamView[]> {
  const url = conversationId ? `/api/ultrateam?conversationId=${encodeURIComponent(conversationId)}` : '/api/ultrateam';
  const response = await fetch(withWorkspace(url, workspace), { cache: 'no-store' });
  return (await answer<{ teams: UltrateamView[] }>(response)).teams;
}

/** The team after the change; `task` is the task that `change-task` changed, or the new one it made from a finished one. */
export async function actOnTeam(teamId: string, action: UltrateamAction, place: TeamPlace = {}): Promise<{ team: UltrateamView; task?: string }> {
  const response = await fetch(teamUrl(teamId, place), {
    method: 'PATCH', headers: place.machineId ? OWNER_ACTION_HEADERS : { 'Content-Type': 'application/json' }, body: JSON.stringify(action),
  });
  return answer<{ team: UltrateamView; task?: string }>(response);
}

export async function readEventsPage(teamId: string, after: string | null, limit: number, place: TeamPlace = {}): Promise<UltrateamEventsPage> {
  const query = new URLSearchParams({ limit: String(limit) });
  if (after) query.set('after', after);
  const response = await fetch(teamUrl(teamId, place, '/events', query), { cache: 'no-store' });
  return answer<UltrateamEventsPage>(response);
}

/** Every event after `after`, page by page (bounded, so a huge history cannot hold the view forever). */
export async function readAllEvents(teamId: string, after: string | null, place: TeamPlace = {}, maxPages = 50): Promise<{ events: UltrateamEvent[]; cursor: string | null }> {
  const events: UltrateamEvent[] = [];
  let cursor = after;
  for (let page = 0; page < maxPages; page++) {
    const next = await readEventsPage(teamId, cursor, 1000, place);
    events.push(...next.events);
    cursor = next.cursor;
    if (!next.more) break;
  }
  return { events, cursor };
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
  return (await answer<{ models: UltrateamModelChoice[] }>(response)).models;
}

/** A chat as a path on the machine that holds it. */
export function chatPath(conversationId: string, workspace?: string): string {
  const query = new URLSearchParams({ conversation: conversationId });
  if (workspace) query.set('workspace', workspace);
  return `/chat?${query.toString()}`;
}

/** The address of a page on a linked machine's FLUJO, with a one-time ticket (`POST /api/fleet/machines/[id]/open`). */
export async function openOnMachine(machineId: string, path: string): Promise<string> {
  const response = await fetch(`/api/fleet/machines/${encodeURIComponent(machineId)}/open`, {
    method: 'POST', headers: OWNER_ACTION_HEADERS, body: JSON.stringify({ path }),
  });
  return (await answer<FleetOpenResult>(response)).url;
}

/** The linked machines a member can run on; an empty list where this FLUJO has no Fleet yet. */
export async function readLinkedMachines(): Promise<{ thisMachineId?: string; machines: FleetMachineView[] }> {
  const response = await fetch('/api/fleet', { cache: 'no-store' });
  if (response.status === 404) return { machines: [] };
  const overview = await answer<FleetOverview>(response);
  return { thisMachineId: overview.thisMachine?.machineId, machines: (overview.machines ?? []).filter((machine) => !machine.isThis) };
}
