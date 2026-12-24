import path from 'node:path';

declare global {
  var __flujoProjectBranches: Map<string, string> | undefined;
}

const branches = globalThis.__flujoProjectBranches ??= new Map();

/** The chat list names the branch of a folder without asking Git again: it takes what the last look at Git found. */
export function knownBranch(folder: string): string | undefined {
  return branches.get(path.resolve(folder));
}

export function rememberBranches(found: Array<{ path: string; branch: string | null }>): void {
  for (const { path: folder, branch } of found) {
    if (branch) branches.set(path.resolve(folder), branch);
    else branches.delete(path.resolve(folder));
  }
}
