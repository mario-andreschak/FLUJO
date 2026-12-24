import { PersonaRuntimeLockTimeoutError, withSharedFileRuntimeLock } from '../enduringAgents/runtimeLock';
import { readPrivateApprovalAsync } from './trustedHostMcp';

/** Writers of the approval list take turns. The lock of a writer that crashed is taken over, a living one is waited for. */
export async function withPrivateApprovalLedgerLock<T>(filename: string, signal: AbortSignal, action: () => Promise<T>): Promise<T> {
  await readPrivateApprovalAsync(filename, signal);
  try {
    return await withSharedFileRuntimeLock(filename, async () => {
      if (signal.aborted) throw new Error('Private approval request retired.');
      return action();
    }, signal);
  } catch (error) {
    if (error instanceof PersonaRuntimeLockTimeoutError) throw new Error('Private approval writer unavailable.', { cause: error });
    throw error;
  }
}
