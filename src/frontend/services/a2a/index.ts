'use client';

import type {
  A2AInvokeRequest,
  A2AInvokeResult,
  A2APeerView,
  RegisterA2APeerInput,
} from '@/shared/types/a2a';
import type { FleetDirectoryEntry, FleetUseRequest, FleetUseResult } from '@/shared/types/fleet';
import { OWNER_ACTION_HEADERS } from '@/frontend/utils/ownerAction';
import { withWorkspaceUrl } from '@/frontend/utils/workspaceSelection';

async function parseJson<T>(response: Response, fallbackError: string): Promise<T> {
  const data = await response.json().catch(() => null);
  if (!response.ok) {
    const message =
      data && typeof data === 'object' && 'error' in data && typeof data.error === 'string'
        ? data.error
        : data
            && typeof data === 'object'
            && 'problem' in data
            && data.problem
            && typeof data.problem === 'object'
            && 'message' in data.problem
          ? String(data.problem.message)
          : fallbackError;
    throw new Error(message);
  }
  return data as T;
}

class A2AAndFleetAgentsService {
  async listPeers(signal?: AbortSignal): Promise<A2APeerView[]> {
    const res = await fetch(withWorkspaceUrl('/api/a2a/peers'), { signal, cache: 'no-store' });
    const parsed = await parseJson<{ peers: A2APeerView[] }>(res, 'Could not load A2A agents.');
    return Array.isArray(parsed.peers) ? parsed.peers : [];
  }

  async registerPeer(input: RegisterA2APeerInput): Promise<A2APeerView> {
    const res = await fetch(withWorkspaceUrl('/api/a2a/peers'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    });
    const parsed = await parseJson<{ peer: A2APeerView }>(res, 'Could not connect A2A agent.');
    return parsed.peer;
  }

  async deletePeer(peerId: string): Promise<void> {
    const res = await fetch(withWorkspaceUrl(`/api/a2a/peers/${encodeURIComponent(peerId)}`), {
      method: 'DELETE',
    });
    await parseJson<{ deleted: boolean }>(res, 'Could not remove A2A agent.');
  }

  async invokePeer(peerId: string, input: A2AInvokeRequest): Promise<A2AInvokeResult> {
    const res = await fetch(withWorkspaceUrl(`/api/a2a/peers/${encodeURIComponent(peerId)}/invoke`), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    });
    return parseJson<A2AInvokeResult>(res, 'A2A invocation failed.');
  }

  async listFleetDirectory(signal?: AbortSignal): Promise<FleetDirectoryEntry[]> {
    const res = await fetch(withWorkspaceUrl('/api/fleet/directory'), { signal, cache: 'no-store' });
    if (res.status === 403) return [];
    const parsed = await parseJson<{ machines?: FleetDirectoryEntry[] } | FleetDirectoryEntry[]>(
      res,
      'Could not load linked Fleet machines.',
    );
    if (Array.isArray(parsed)) return parsed;
    return Array.isArray(parsed.machines) ? parsed.machines : [];
  }

  async useFleetItemHere(machineId: string, request: FleetUseRequest): Promise<FleetUseResult> {
    const res = await fetch(
      withWorkspaceUrl(`/api/fleet/machines/${encodeURIComponent(machineId)}/use`),
      {
        method: 'POST',
        headers: OWNER_ACTION_HEADERS,
        body: JSON.stringify(request),
      },
    );
    return parseJson<FleetUseResult>(res, 'Could not enable remote machine agent here.');
  }
}

export const a2aService = new A2AAndFleetAgentsService();
