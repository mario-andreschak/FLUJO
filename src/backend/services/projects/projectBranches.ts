import path from 'node:path';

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
  for (const { path: folder, branch } of found) branches.set(path.resolve(folder), branch);
}
