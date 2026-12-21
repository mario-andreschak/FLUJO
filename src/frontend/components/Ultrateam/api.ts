import type { FleetMachineView, FleetOverview } from '@/shared/types/fleet';
import type { UltrateamAction, UltrateamEvent, UltrateamEventsPage, UltrateamModelChoice, UltrateamView } from '@/shared/types/ultrateam';

/** The team view's calls to this FLUJO (#1870). Every failure is thrown with the server's own words. */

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

export async function readTeam(teamId: string, workspace?: string): Promise<UltrateamView> {
  const response = await fetch(withWorkspace(`/api/ultrateam/${encodeURIComponent(teamId)}`, workspace), { cache: 'no-store' });
  return (await answer<{ team: UltrateamView }>(response)).team;
}

export async function readChatTeams(conversationId?: string, workspace?: string): Promise<UltrateamView[]> {
  const url = conversationId ? `/api/ultrateam?conversationId=${encodeURIComponent(conversationId)}` : '/api/ultrateam';
  const response = await fetch(withWorkspace(url, workspace), { cache: 'no-store' });
  return (await answer<{ teams: UltrateamView[] }>(response)).teams;
}

export async function actOnTeam(teamId: string, action: UltrateamAction, workspace?: string): Promise<UltrateamView> {
  const response = await fetch(withWorkspace(`/api/ultrateam/${encodeURIComponent(teamId)}`, workspace), {
    method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(action),
  });
  return (await answer<{ team: UltrateamView }>(response)).team;
}

export async function readEventsPage(teamId: string, after: string | null, limit: number, workspace?: string): Promise<UltrateamEventsPage> {
  const query = new URLSearchParams({ limit: String(limit) });
  if (after) query.set('after', after);
  const response = await fetch(withWorkspace(`/api/ultrateam/${encodeURIComponent(teamId)}/events?${query}`, workspace), { cache: 'no-store' });
  return answer<UltrateamEventsPage>(response);
}

/** Every event after `after`, page by page (bounded, so a huge history cannot hold the view forever). */
export async function readAllEvents(teamId: string, after: string | null, workspace?: string, maxPages = 50): Promise<{ events: UltrateamEvent[]; cursor: string | null }> {
  const events: UltrateamEvent[] = [];
  let cursor = after;
  for (let page = 0; page < maxPages; page++) {
    const next = await readEventsPage(teamId, cursor, 1000, workspace);
    events.push(...next.events);
    cursor = next.cursor;
    if (!next.more) break;
  }
  return { events, cursor };
}

export async function readModelChoices(machineId?: string, workspace?: string): Promise<UltrateamModelChoice[]> {
  const url = machineId ? `/api/ultrateam/models?machineId=${encodeURIComponent(machineId)}` : '/api/ultrateam/models';
  const response = await fetch(withWorkspace(url, workspace), { cache: 'no-store' });
  return (await answer<{ models: UltrateamModelChoice[] }>(response)).models;
}

/** The linked machines a member can run on; an empty list where this FLUJO has no Fleet yet. */
export async function readLinkedMachines(): Promise<{ thisMachineId?: string; machines: FleetMachineView[] }> {
  const response = await fetch('/api/fleet', { cache: 'no-store' });
  if (response.status === 404) return { machines: [] };
  const overview = await answer<FleetOverview>(response);
  return { thisMachineId: overview.thisMachine?.machineId, machines: (overview.machines ?? []).filter((machine) => !machine.isThis) };
}
