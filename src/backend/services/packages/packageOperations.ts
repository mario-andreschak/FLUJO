import { createHash } from 'node:crypto';
import { PersonaRuntimeLockTimeoutError, withWorkspaceRuntimeLock } from '@/backend/services/enduringAgents/runtimeLock';
import { createLogger } from '@/utils/logger';

const log = createLogger('backend/services/packages/packageOperations');

/** One change of a package after the other, also when two FLUJOs share the folder. Nothing in `task` may change the same package again. */
export async function withPackageOperation<T>(packageName: string, task: () => Promise<T>): Promise<T> {
  const lockName = `package-${createHash('sha256').update(packageName).digest('hex').slice(0, 40)}`;
  let running: Promise<T> | undefined;
  for (;;) {
    try {
      return await withWorkspaceRuntimeLock(lockName, () => running = task());
    } catch (error) {
      if (running) return running;
      if (error instanceof PersonaRuntimeLockTimeoutError) continue;
      log.warn(`The change of the package ${packageName} goes on although its turn could not be written down`, error);
      return task();
    }
  }
}
