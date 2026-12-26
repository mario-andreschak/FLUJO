import type { DeletedSummary } from '@/shared/types/trash';

export interface InstalledPackage {
  packageName: string;
  packageId?: string;
  version: string;
  newVersion?: string;
  installedAt: string;
  /** The apps it brought, by their names. */
  apps?: string[];
  /** The apps of it nothing is known about yet, for example because the public list of apps did not answer. */
  notHere?: { name: string; reason: string }[];
  entityCounts: { flows: number; models: number; servers: number; plannedExecutions: number };
}

const read = async (query = ''): Promise<InstalledPackage[]> => {
  const response = await fetch(`/api/packages/installed${query}`);
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return ((await response.json()) as { packages?: InstalledPackage[] }).packages ?? [];
};

/** What was installed from the directory. */
export const readInstalled = () => read();

/** The new versions by the name of the package. Asks the directory, which can take a while or be out of reach. */
export const readUpdates = async (): Promise<Record<string, InstalledPackage>> =>
  Object.fromEntries((await read('?updates=1')).filter(({ newVersion }) => newVersion).map(item => [item.packageName, item]));

/** Takes away what the package brought, but nothing that was there before. Undo brings it back. */
export async function uninstall(packageName: string): Promise<{ deleted?: DeletedSummary; left: string[] }> {
  const response = await fetch('/api/packages/uninstall', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ packageName }),
  });
  const body = (await response.json().catch(() => null)) as { error?: string; deleted?: DeletedSummary; errors?: { id: string; label?: string }[] } | null;
  if (!response.ok || !body) throw new Error(body?.error ?? `HTTP ${response.status}`);
  return { deleted: body.deleted, left: (body.errors ?? []).map(({ id, label }) => label ?? id) };
}
