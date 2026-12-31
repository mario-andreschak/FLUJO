/** Git state of a project folder, as reported by `/api/projects`. */
export interface ProjectGitInfo {
  repoRoot: string;
  branch: string | null;
  head: string | null;
  changes: number;
  upstream: string | null;
  ahead: number;
  behind: number;
  branches: string[];
  remoteBranches: string[];
  /** `managed` worktrees are the ones FLUJO created, beside the repository. */
  worktrees: { path: string; branch: string | null; head: string | null; main: boolean; managed: boolean }[];
}

export interface ProjectInfo {
  path: string;
  name: string;
  git: ProjectGitInfo | null;
  /** The folder has Git, but it could not be read this time. */
  gitFailed?: true;
  /** The folder cannot be found: deleted, renamed or on a drive that is not connected. */
  missing?: boolean;
  /** False when folder restrictions keep the agents out of this folder. */
  agentsCanWork?: boolean;
}

export type ProjectAction =
  | 'add'
  | 'remove'
  | 'activate'
  | 'bindChat'
  | 'switchBranch'
  | 'createBranch'
  | 'addWorktree'
  | 'removeWorktree';

/** Last path segment of a folder, for compact labels. */
export function folderName(folder: string): string {
  const parts = folder.split(/[\\/]+/).filter(Boolean);
  return parts[parts.length - 1] ?? folder;
}

/** Remote branch names as Git's `switch` accepts them (`origin/x` → `x`). */
export function switchableBranches(git: ProjectGitInfo | null): string[] {
  if (!git) return [];
  const names = new Set(git.branches);
  if (git.branch) names.add(git.branch);
  for (const remote of git.remoteBranches) names.add(remote.slice(remote.indexOf('/') + 1));
  return [...names].sort((a, b) => a.localeCompare(b));
}
