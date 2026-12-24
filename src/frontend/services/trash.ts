import type { TrashEntry } from '@/shared/types/trash';

async function request(path: string, init?: RequestInit): Promise<unknown> {
  const response = await fetch(`/api/trash${path}`, init);
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.json();
}

export const trashService = {
  /** With `ownerId`, only what belonged to that one thing. */
  async list(kind: string, ownerId?: string): Promise<TrashEntry[]> {
    const entries = await request(`?${new URLSearchParams({ kind, ...(ownerId ? { ownerId } : {}) })}`);
    return Array.isArray(entries) ? entries : [];
  },
  async restore(id: string): Promise<void> {
    await request(`/${encodeURIComponent(id)}/restore`, { method: 'POST' });
  },
  async deleteForGood(id: string): Promise<void> {
    await request(`/${encodeURIComponent(id)}`, { method: 'DELETE' });
  },
};
