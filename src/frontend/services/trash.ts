import type { TrashEntry } from '@/shared/types/trash';
import { request } from '@/frontend/utils/request';

const TRASH = '/api/trash';

export const trashService = {
  /** With `ownerId`, only what belonged to that one thing. */
  async list(kind: string, ownerId?: string): Promise<TrashEntry[]> {
    const entries = await request<unknown>(`${TRASH}?${new URLSearchParams({ kind, ...(ownerId ? { ownerId } : {}) })}`);
    return Array.isArray(entries) ? entries : [];
  },
  async restore(id: string): Promise<void> {
    await request(`${TRASH}/${encodeURIComponent(id)}/restore`, 'POST');
  },
  async deleteForGood(id: string): Promise<void> {
    await request(`${TRASH}/${encodeURIComponent(id)}`, 'DELETE');
  },
};
