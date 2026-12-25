import { sleep } from '@/backend/utils/sleep';
import { abortable } from '@/utils/abortable';
import { withWorkspaceRecoveryCapture } from './workspaceMutationGate';

const DRAIN_PAUSE_MS = 5_000;

/** Writers that do not come to an end are let go in between, so nobody waits for the copy and it still gets its moment. */
export async function whileWritersWait<T>(
  task: (generation: number) => Promise<T>,
  options: { workspace?: string; timeoutMs?: number; signal?: AbortSignal } = {},
): Promise<T> {
  for (;;) {
    try {
      return await withWorkspaceRecoveryCapture(task, options);
    } catch (error) {
      if (!(error instanceof Error) || !['WorkspaceSnapshotBusyError', 'WorkspaceSnapshotTimeoutError'].includes(error.name)) throw error;
      await abortable(sleep(DRAIN_PAUSE_MS), options.signal);
    }
  }
}
