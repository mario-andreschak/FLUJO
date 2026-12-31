import { flowService } from '@/frontend/services/flow';
import { MODEL_CATALOG_CHANGED_EVENT } from '@/frontend/services/model';
import { request } from '@/frontend/utils/request';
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

const read = async (query = ''): Promise<InstalledPackage[]> =>
  (await request<{ packages?: InstalledPackage[] }>(`/api/packages/installed${query}`)).packages ?? [];

/** What was installed as a package. */
export const readInstalled = () => read();

/** The new versions by the name of the package. Asks the directory, which can take a while or be out of reach. */
export const readUpdates = async (): Promise<Record<string, InstalledPackage>> =>
  Object.fromEntries((await read('?updates=1')).filter(({ newVersion }) => newVersion).map(item => [item.packageName, item]));

/** Takes away what the package brought, but nothing that was there before. Undo brings it back. */
export async function uninstall(packageName: string): Promise<{ deleted?: DeletedSummary; left: string[] }> {
  const { deleted, errors = [] } = await request<{ deleted?: DeletedSummary; errors?: { id: string; label?: string }[] }>('/api/packages/uninstall', 'POST', { packageName });
  flowService.forgetFlows();
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(MODEL_CATALOG_CHANGED_EVENT));
  return { deleted, left: errors.map(({ id, label }) => label ?? id) };
}
