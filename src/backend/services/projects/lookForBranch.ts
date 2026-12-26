import path from 'node:path';
import { createLogger } from '@/utils/logger';
import { retryTransientFileOperation } from '@/utils/transientFileRetry';
import { workspaceCacheKey } from '@/utils/workspace';
import { knownBranch, rememberBranches } from './projectBranches';
import { readProjectGit } from './projectGit';

const log = createLogger('backend/services/projects/lookForBranch');

declare global {
  var __flujoBranchLooks: Map<string, Set<string>> | undefined;
}

/** The chats that wait to hear on which branch a folder is. */
const looks = globalThis.__flujoBranchLooks ??= new Map();

async function look(folder: string, chats: Set<string>): Promise<void> {
  await retryTransientFileOperation(() => readProjectGit(folder), {
    label: 'folder-branch',
    isTransient: () => true,
    delaysMs: failures => Math.min(500 * 2 ** failures, 60_000),
    onRetry: error => log.warn(`Could not see on which branch ${folder} is. It is looked at again.`, error),
  });
  if (knownBranch(folder) === undefined) rememberBranches([{ path: folder, branch: null }]);
  const { tellSetup } = await import('@/backend/execution/flow/chatSetup/tellSetup');
  await Promise.all([...chats].map(id => tellSetup(id)));
}

/** Nobody has looked at this folder since FLUJO started. Its branch is read now, and the chat says it as soon as it is known. */
export function lookForBranch(folder: string, chat: string): void {
  const place = path.resolve(folder);
  const key = workspaceCacheKey('folder-branch', place);
  const waiting = looks.get(key);
  if (waiting) {
    waiting.add(chat);
    return;
  }
  const chats = new Set([chat]);
  looks.set(key, chats);
  void look(place, chats).finally(() => looks.delete(key));
}
