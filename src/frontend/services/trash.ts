import type { TrashEntry } from '@/shared/types/trash';
import { pageWords } from '@/frontend/i18n/pageWords';
import { flowService } from '@/frontend/services/flow';
import { MODEL_CATALOG_CHANGED_EVENT } from '@/frontend/services/model';
import { OWNER_ACTION_HEADERS } from '@/frontend/utils/ownerAction';
import { answerOf, request, RequestError, ToldError } from '@/frontend/utils/request';

/** What belongs to the whole installation has its own address. Its trash ids are the kind, `~` and the id there. */
const OWN_ADDRESS: Record<string, string> = { machine: '/api/fleet/links/deleted', workspace: '/api/workspaces/deleted' };

async function change(trashId: string, method: 'POST' | 'DELETE'): Promise<void> {
  const [kind, ...rest] = trashId.split('~');
  const own = OWN_ADDRESS[kind];
  if (!own || rest.length === 0) return request(`/api/trash/${encodeURIComponent(trashId)}${method === 'POST' ? '/restore' : ''}`, method);
  await answerOf(await fetch(`${own}/${encodeURIComponent(rest.join('~'))}`, { method, headers: OWNER_ACTION_HEADERS, body: '{}' }));
}

/** The other machine cut the connection itself, so nothing here can connect it again. */
const needsInvitation = (error: unknown) => error instanceof RequestError && (error.code === 'PEER_REFUSED' || error.code === 'NOT_LINKED');

export const trashService = {
  /** With `ownerId`, only what belonged to that one thing. */
  async list(kind: string, ownerId?: string): Promise<TrashEntry[]> {
    const entries = await request<unknown>(OWN_ADDRESS[kind] ?? `/api/trash?${new URLSearchParams({ kind, ...(ownerId ? { ownerId } : {}) })}`);
    return Array.isArray(entries) ? entries : [];
  },
  async restore(id: string): Promise<void> {
    await change(id, 'POST').catch((error: unknown) => {
      throw needsInvitation(error) ? new ToldError(pageWords('gone.needsInvitation')) : error;
    });
    flowService.forgetFlows();
    if (typeof window !== 'undefined') window.dispatchEvent(new Event(MODEL_CATALOG_CHANGED_EVENT));
  },
  async deleteForGood(id: string): Promise<void> {
    await change(id, 'DELETE');
  },
};
