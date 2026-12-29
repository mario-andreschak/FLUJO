import path from 'node:path';
import { tellConversationIndex } from '@/backend/execution/flow/conversationNews';
import { tellChangeEverywhere } from '@/utils/workspaceChanges';

declare global {
  var __flujoProjectBranches: Map<string, string | null> | undefined;
}

const branches = globalThis.__flujoProjectBranches ??= new Map();

/**
 * The chat list names the branch of a folder without asking Git again: it takes what the last look at Git found. `null`
 * is a folder without a branch, and nobody has looked at a folder that is missing here since FLUJO started.
 */
export function knownBranch(folder: string): string | null | undefined {
  return branches.get(path.resolve(folder));
}

export function rememberBranches(found: Array<{ path: string; branch: string | null }>): void {
  let changed = false;
  for (const { path: folder, branch } of found) {
    const resolved = path.resolve(folder);
    if (branches.has(resolved) && branches.get(resolved) === branch) continue;
    branches.set(resolved, branch);
    changed = true;
    tellConversationIndex({ type: 'branch:changed', folder: resolved, branch });
  }
  if (changed) tellChangeEverywhere('projects');
}
