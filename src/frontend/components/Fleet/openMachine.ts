import type { FleetOpenRequest, FleetOpenResult, FleetProblem } from '@/shared/types/fleet';
import { FLEET_API } from './api';
import type { FleetActionRunner } from './useFleetAction';

export type OpenWindow = (url: string, popup: Window | null) => void;

export function defaultOpenWindow(url: string, popup: Window | null): void {
  if (popup && !popup.closed) {
    popup.opener = null;
    popup.location.href = url;
    return;
  }
  window.open(url, '_blank', 'noopener');
}

/** Opening another machine takes a round trip; a blank window opened right away still counts as the person's click. */
export function reserveWindow(): Window | null {
  return typeof window !== 'undefined' && typeof window.open === 'function' ? window.open('about:blank', '_blank') : null;
}

/** The chat a team works in, as a path on the machine that hosts it. */
export function chatPath(conversationId: string, workspace?: string): string {
  const query = new URLSearchParams({ conversation: conversationId });
  if (workspace) query.set('workspace', workspace);
  return `/chat?${query.toString()}`;
}

/**
 * Opens another machine's FLUJO in a new window, at `path` when given (`POST /api/fleet/machines/[id]/open`).
 * Call `reserveWindow()` in the click handler and pass its window here. Answers the problem when it failed.
 */
export async function openMachine(
  actions: FleetActionRunner, key: string, machineId: string, popup: Window | null, openWindow: OpenWindow, path?: string,
): Promise<FleetProblem | null> {
  const body: FleetOpenRequest = path ? { path } : {};
  const result = await actions.run<FleetOpenResult>(key, FLEET_API.machineOpen(machineId), { method: 'POST', body, timeoutMs: 2 * 60_000 });
  if (!result.ok || !result.data?.url) {
    popup?.close();
    return result.ok ? null : result.problem;
  }
  openWindow(result.data.url, popup);
  return null;
}
