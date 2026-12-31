// Jest-only compatibility adapter for tests that exercise the historical backend
// module paths. Standalone subprocess tests load @flujo-ai/mcp-shared from its
// compiled workspace package and therefore do not pass through this adapter.
import { getDataDir } from '@/utils/paths';
import { envRoots, loadEffectiveRoots as loadBackendEffectiveRoots } from '@/backend/services/mcp/internal/confinement';
import {
  narrowToCallRoots,
  workingBaseDir as packageWorkingBaseDir,
} from '../../mcp-servers/shared/src/index';

export { createLogger } from '@/utils/logger';
export { getDataDir };
export {
  envRoots,
  isInside,
} from '@/backend/services/mcp/internal/confinement';
export { killProcessTree } from '@/utils/process/killProcessTree';
// Bash waits for the standalone package's close-event contract, which differs
// from the backend helper's exit-event contract and options signature.
export {
  killProcessTreeAndWait,
  type ProcessTreeTerminationResult,
} from '../../mcp-servers/shared/src/index';

export {
  assertProjectDirAvailable,
  callFoldersOf,
  callRootsOf,
  currentProjectDir,
  isForOwnFilesOnly,
  missingProjectDirMessage,
  narrowToCallRoots,
  projectDirOf,
  projectDirOutsideRootsMessage,
  runWithCallFolders,
  runWithProjectDir,
  type CallFolders,
} from '../../mcp-servers/shared/src/index';

// The package's roots, read through the backend's persisted-roots adapter, then
// limited to the call's own folders exactly as the package does.
export async function loadEffectiveRoots(
  serverName: string,
  envVarNames: string | string[],
  callerNodeId?: string,
): Promise<string[]> {
  return narrowToCallRoots(await loadBackendEffectiveRoots(serverName, envVarNames, callerNodeId), envRoots(envVarNames) ?? []);
}

// The package's choice, with the backend data dir used above.
export function workingBaseDir(roots: readonly string[]): string {
  return packageWorkingBaseDir(roots, getDataDir());
}

export type RootsProvider = () => Promise<Array<{ uri: string }>>;

// Package entrypoints install a roots provider before accepting requests. Jest's
// direct handler tests use the backend confinement adapter above instead.
export function configureRootsProvider(_provider: RootsProvider | undefined): void {
  // Intentionally empty in the compatibility test environment.
}
