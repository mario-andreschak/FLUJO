import { getCurrentWorkspace } from '@/utils/workspace';
import { onStoredChange } from './storedChanges';

const LONGEST_REST_MS = 24 * 60 * 60_000;

/** When each regular job looked last in a workspace in which nothing was saved since then. */
const looked = new Map<string, Map<string, number>>();
onStoredChange(({ workspace }) => { looked.delete(workspace); });

/**
 * Runs a regular job in the current workspace, unless nothing was saved there since it ran last. What becomes too old
 * just by waiting is found by one look a day. A job that failed runs again the next time.
 */
export async function lookWhenSaved(job: string, look: () => Promise<unknown>): Promise<void> {
  const workspace = getCurrentWorkspace();
  const last = looked.get(workspace)?.get(job);
  if (last !== undefined && Date.now() - last < LONGEST_REST_MS) return;
  await look();
  looked.set(workspace, (looked.get(workspace) ?? new Map<string, number>()).set(job, Date.now()));
}
