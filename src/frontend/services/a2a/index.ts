'use client';

import type { A2APeerView, RegisterA2APeerInput } from '@/shared/types/a2a';
import { OWNER_ACTION_HEADERS } from '@/frontend/utils/ownerAction';
import { withWorkspaceUrl } from '@/frontend/utils/workspaceSelection';

const PEERS = '/api/a2a/peers';
const peerUrl = (peerId: string) => withWorkspaceUrl(`${PEERS}/${encodeURIComponent(peerId)}`);

/** The server's own words, and the address the person has to agree to when the agent answers somewhere else. */
export class OutsideAgentError extends Error {
  constructor(message: string, readonly otherAddress?: string) {
    super(message);
    this.name = 'OutsideAgentError';
  }
}

async function answer<T>(response: Response): Promise<T> {
  const data = await response.json().catch(() => null) as { error?: unknown; address?: unknown } | null;
  if (response.ok && data) return data as T;
  throw new OutsideAgentError(
    typeof data?.error === 'string' && data.error ? data.error : `HTTP ${response.status}`,
    typeof data?.address === 'string' ? data.address : undefined,
  );
}

/** The outside agents of this workspace. */
export const a2aService = {
  async listPeers(): Promise<A2APeerView[]> {
    const { peers } = await answer<{ peers?: A2APeerView[] }>(await fetch(withWorkspaceUrl(PEERS), { cache: 'no-store' }));
    return Array.isArray(peers) ? peers : [];
  },

  async registerPeer(input: RegisterA2APeerInput): Promise<A2APeerView> {
    return (await answer<{ peer: A2APeerView }>(await fetch(withWorkspaceUrl(PEERS), {
      method: 'POST', headers: OWNER_ACTION_HEADERS, body: JSON.stringify(input),
    }))).peer;
  },

  async refreshPeer(peerId: string, updates: { confirmedOrigin?: string } = {}): Promise<A2APeerView> {
    return (await answer<{ peer: A2APeerView }>(await fetch(peerUrl(peerId), {
      method: 'PATCH', headers: OWNER_ACTION_HEADERS, body: JSON.stringify(updates),
    }))).peer;
  },

  /** Removes the agent and its AI here; the names of AIs that could not be removed with it come back. */
  async deletePeer(peerId: string): Promise<string[]> {
    const { modelsLeft } = await answer<{ modelsLeft?: string[] }>(await fetch(peerUrl(peerId), { method: 'DELETE', headers: OWNER_ACTION_HEADERS, keepalive: true }));
    return modelsLeft ?? [];
  },
};
