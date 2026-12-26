'use client';

import type { A2APeerView, RegisterA2APeerInput } from '@/shared/types/a2a';
import { OWNER_ACTION_HEADERS } from '@/frontend/utils/ownerAction';
import { withWorkspaceUrl } from '@/frontend/utils/workspaceSelection';
import { answerOf } from '@/frontend/utils/request';

const PEERS = '/api/a2a/peers';
const peerUrl = (peerId: string) => withWorkspaceUrl(`${PEERS}/${encodeURIComponent(peerId)}`);

/** The outside agents of this workspace. */
export const a2aService = {
  async listPeers(): Promise<A2APeerView[]> {
    const { peers } = await answerOf<{ peers?: A2APeerView[] }>(await fetch(withWorkspaceUrl(PEERS), { cache: 'no-store' }));
    return Array.isArray(peers) ? peers : [];
  },

  async registerPeer(input: RegisterA2APeerInput): Promise<A2APeerView> {
    return (await answerOf<{ peer: A2APeerView }>(await fetch(withWorkspaceUrl(PEERS), {
      method: 'POST', headers: OWNER_ACTION_HEADERS, body: JSON.stringify(input),
    }))).peer;
  },

  async refreshPeer(peerId: string, updates: { confirmedOrigin?: string } = {}): Promise<A2APeerView> {
    return (await answerOf<{ peer: A2APeerView }>(await fetch(peerUrl(peerId), {
      method: 'PATCH', headers: OWNER_ACTION_HEADERS, body: JSON.stringify(updates),
    }))).peer;
  },

  /** Puts the agent and its AIs in the trash. `modelsLeft` names the AIs that could not be deleted with it. */
  async deletePeer(peerId: string): Promise<{ trashId: string; modelsLeft: string[] }> {
    return answerOf(await fetch(peerUrl(peerId), { method: 'DELETE', headers: OWNER_ACTION_HEADERS }));
  },
};
