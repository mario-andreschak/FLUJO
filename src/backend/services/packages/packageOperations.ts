import { createHash } from 'node:crypto';
import {
  PersonaRuntimeLockTimeoutError,
  withWorkspaceRuntimeLock,
} from '@/backend/services/enduringAgents/runtimeLock';

const operationLockName = (packageName: string) =>
  `package-${createHash('sha256').update(packageName).digest('hex').slice(0, 40)}`;

async function withRetriedWorkspaceLock<T>(lockName: string, task: () => Promise<T>): Promise<T> {
  for (;;) {
    try {
      return await withWorkspaceRuntimeLock(lockName, task);
    } catch (error) {
      if (!(error instanceof PersonaRuntimeLockTimeoutError)) throw error;
    }
  }
}

export function withPackageOperation<T>(packageName: string, task: () => Promise<T>): Promise<T> {
  return withRetriedWorkspaceLock(operationLockName(packageName), task);
}

export function withFilePackageNameAllocation<T>(task: () => Promise<T>): Promise<T> {
  return withRetriedWorkspaceLock('package-file-name-allocation', task);
}
