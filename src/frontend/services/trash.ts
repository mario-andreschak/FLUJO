import type { TrashEntry } from '@/shared/types/trash';

async function request(path: string, init?: RequestInit): Promise<unknown> {
  const response = await fetch(`/api/trash${path}`, init);
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.json();
}

export const trashService = {
  async list(kind: string): Promise<TrashEntry[]> {
    const entries = await request(`?kind=${encodeURIComponent(kind)}`);
    return Array.isArray(entries) ? entries : [];
  },
  async restore(id: string): Promise<void> {
    await request(`/${encodeURIComponent(id)}/restore`, { method: 'POST' });
  },
  async deleteForGood(id: string): Promise<void> {
    await request(`/${encodeURIComponent(id)}`, { method: 'DELETE' });
  },
};
