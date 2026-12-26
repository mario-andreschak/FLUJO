import type { TrashEntry } from '@/shared/types/trash';

/** What belongs to the whole installation has its own address. Its trash ids are the kind, `~` and the id there. */
const OWN_ADDRESS: Record<string, string> = { machine: '/api/fleet/links/deleted', workspace: '/api/workspaces/deleted' };

/** `code`: why it could not be done, where the server knows it. */
export class TrashError extends Error {
  constructor(status: number, readonly code?: string) {
    super(`HTTP ${status}`);
    this.name = 'TrashError';
  }
}

/** The other machine cut the connection itself, so nothing here can connect it again. */
export const needsInvitation = (code: string | undefined): boolean => code === 'PEER_REFUSED' || code === 'NOT_LINKED';

async function request(address: string, init?: RequestInit): Promise<unknown> {
  const response = await fetch(address, init);
  if (response.ok) return response.json();
  const { problem, code } = await response.json().catch(() => ({})) as { problem?: { code?: string }; code?: string };
  throw new TrashError(response.status, problem?.code ?? code);
}

const ownerChange = (method: string): RequestInit =>
  ({ method, headers: { 'Content-Type': 'application/json', 'X-Flujo-Owner-Action': '1' }, body: '{}' });

function change(trashId: string, method: 'POST' | 'DELETE'): Promise<unknown> {
  const [kind, ...rest] = trashId.split('~');
  const own = OWN_ADDRESS[kind];
  if (own && rest.length > 0) return request(`${own}/${encodeURIComponent(rest.join('~'))}`, ownerChange(method));
  return request(`/api/trash/${encodeURIComponent(trashId)}${method === 'POST' ? '/restore' : ''}`, { method });
}

export const trashService = {
  /** With `ownerId`, only what belonged to that one thing. */
  async list(kind: string, ownerId?: string): Promise<TrashEntry[]> {
    const entries = await request(OWN_ADDRESS[kind] ?? `/api/trash?${new URLSearchParams({ kind, ...(ownerId ? { ownerId } : {}) })}`);
    return Array.isArray(entries) ? entries : [];
  },
  async restore(id: string): Promise<void> {
    await change(id, 'POST');
  },
  async deleteForGood(id: string): Promise<void> {
    await change(id, 'DELETE');
  },
};
