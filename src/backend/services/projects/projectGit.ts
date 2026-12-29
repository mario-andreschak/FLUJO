/**
 * Git awareness for workspace projects: which branch a project folder is on,
 * which branches and worktrees exist, and the few mutations the project switcher
 * offers (switch branch, create branch, add/remove a worktree).
 *
 * Every mutation is deliberately conservative: switching branches refuses a
 * dirty working tree (the UI offers a worktree instead), and worktree removal
 * never forces and only touches worktrees FLUJO created, so nothing here can
 * discard uncommitted work or another tool's checkout.
 */
import path from 'path';
import fs from 'fs/promises';
import { simpleGit, type SimpleGit } from 'simple-git';
import { LONG_PATHS } from '@/utils/git/longPaths';
import { isSafeBranchName } from '@/utils/git/validation';
import { sameFilesystemPath } from '@/utils/workspace';
import { canonicalRealpath, realpath } from '@/utils/realpath';
import { runInWriteChain } from '@/utils/storage/backend';
import { forgetBranch, rememberBranches } from './projectBranches';
import type { ProblemValues } from '@/shared/refusal';

/**
 * Inactivity limit for read-only Git queries. A query that hits it is reported
 * as "could not be read" for that refresh and retried on the next poll.
 * Mutations never get this limit: killing `switch` or `worktree add/remove`
 * half-way would leave a half-updated working tree behind.
 */
const GIT_READ_TIMEOUT_MS = 15_000;
/**
 * Branch names offered as suggestions. The cap only shortens the pick list:
 * any branch, listed or not, can still be typed and Git validates it.
 */
const MAX_LISTED_BRANCHES = 300;

export type ProjectGitErrorCode =
  | 'NOT_A_REPOSITORY'
  | 'INVALID_BRANCH'
  | 'DIRTY_WORKTREE'
  | 'WORKTREE_EXISTS'
  | 'NOT_A_WORKTREE'
  | 'GIT_FAILED';

export class ProjectGitError extends Error {
  constructor(readonly code: ProjectGitErrorCode, message: string, readonly values?: ProblemValues) {
    super(message);
    this.name = 'ProjectGitError';
  }
}

export interface ProjectWorktree {
  path: string;
  /** Short branch name, or null for a detached HEAD. */
  branch: string | null;
  head: string | null;
  /** The repository's main checkout (the first `git worktree list` entry). */
  main: boolean;
  /** Created by FLUJO, i.e. inside the repository's `<repo>.worktrees` folder. */
  managed: boolean;
}

export interface ProjectGitStatus {
  /** Top level of the checkout the queried folder belongs to. */
  repoRoot: string;
  /** Short branch name, or null for a detached HEAD. */
  branch: string | null;
  head: string | null;
  /** Number of changed (modified, staged or untracked) paths. */
  changes: number;
  upstream: string | null;
  ahead: number;
  behind: number;
  branches: string[];
  remoteBranches: string[];
  worktrees: ProjectWorktree[];
}

/** A folder is a repository only through its `.git`. Else a few files with the right names, which anybody may write, would tell Git what to start. */
const ONLY_THROUGH_DOT_GIT = 'safe.bareRepository';

/** Git for read-only queries (bounded) or, with `mutation`, for changes (never killed mid-way). */
function git(baseDir: string, mutation = false): SimpleGit {
  return simpleGit({
    baseDir, config: [LONG_PATHS, `${ONLY_THROUGH_DOT_GIT}=explicit`], allowConfig: [ONLY_THROUGH_DOT_GIT],
    ...(!mutation && { timeout: { block: GIT_READ_TIMEOUT_MS } }),
  });
}

interface WorkingTreeStatus {
  branch: string | null;
  head: string | null;
  upstream: string | null;
  ahead: number;
  behind: number;
  changes: number;
}

/** Parse `git status --porcelain=v2 --branch` (one entry per line). */
export function parseStatusV2(output: string): WorkingTreeStatus {
  const status: WorkingTreeStatus = { branch: null, head: null, upstream: null, ahead: 0, behind: 0, changes: 0 };
  for (const line of output.split(/\r?\n/)) {
    if (!line) continue;
    if (!line.startsWith('# ')) {
      status.changes += 1;
      continue;
    }
    const [key, ...rest] = line.slice(2).split(' ');
    const value = rest.join(' ');
    if (key === 'branch.oid') status.head = value === '(initial)' ? null : value.slice(0, 7) || null;
    else if (key === 'branch.head') status.branch = value === '(detached)' ? null : value || null;
    else if (key === 'branch.upstream') status.upstream = value || null;
    else if (key === 'branch.ab') {
      const counts = /^\+(\d+) -(\d+)$/.exec(value);
      if (counts) {
        status.ahead = Number(counts[1]);
        status.behind = Number(counts[2]);
      }
    }
  }
  return status;
}

/**
 * Working-tree state without taking `.git/index.lock`. FLUJO polls this while
 * agents run Git in the same folder; a plain `git status` refreshes the index
 * and would make their `git add`/`commit` fail with "index.lock exists".
 */
async function readWorkingTreeStatus(repo: SimpleGit): Promise<WorkingTreeStatus> {
  return parseStatusV2(await repo.raw([
    '--no-optional-locks', 'status', '--porcelain=v2', '--branch', '--untracked-files=all',
  ]));
}

function gitFailure(error: unknown): ProjectGitError {
  if (error instanceof ProjectGitError) return error;
  const message = error instanceof Error ? error.message : String(error);
  return new ProjectGitError('GIT_FAILED', message.trim() || 'Git command failed.');
}

async function hasRepositoryAbove(dir: string): Promise<boolean> {
  const isHere = await fs.access(path.join(dir, '.git')).then(() => true, () => false);
  const parent = path.dirname(dir);
  return isHere || (parent !== dir && await hasRepositoryAbove(parent));
}

async function isInRepository(dir: string): Promise<boolean> {
  const folder = await realpath(dir).catch(() => null);
  return folder !== null && (await fs.stat(folder)).isDirectory() && hasRepositoryAbove(folder);
}

/** Top level of the repository containing `dir`, or null when it is not one. Fails when Git cannot say it. */
export async function resolveRepoRoot(dir: string): Promise<string | null> {
  if (!(await isInRepository(dir))) return null;
  try {
    const top = (await git(dir).revparse(['--show-toplevel'])).trim();
    return top ? path.resolve(top) : null;
  } catch (error) {
    throw gitFailure(error);
  }
}

function isInsideFolder(root: string, candidate: string): boolean {
  const rel = path.relative(root, candidate);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

/**
 * Parse `git worktree list --porcelain`. The first entry is the main checkout.
 * Bare entries and prunable ones (their folder is gone) are left out.
 */
export function parseWorktreeList(output: string): ProjectWorktree[] {
  const worktrees: ProjectWorktree[] = [];
  let container: string | null = null;
  output.split(/\r?\n\r?\n/).forEach((block, index) => {
    const lines = block.split(/\r?\n/);
    let current: ProjectWorktree | null = null;
    for (const line of lines) {
      if (line.startsWith('worktree ')) {
        current = { path: path.resolve(line.slice('worktree '.length)), branch: null, head: null, main: index === 0, managed: false };
      } else if (current && line.startsWith('HEAD ')) {
        current.head = line.slice('HEAD '.length).slice(0, 12);
      } else if (current && line.startsWith('branch ')) {
        current.branch = line.slice('branch '.length).replace(/^refs\/heads\//, '');
      }
    }
    if (!current) return;
    if (current.main) container = worktreeContainerFor(current.path);
    if (lines.includes('bare') || lines.some(line => line === 'prunable' || line.startsWith('prunable '))) return;
    current.managed = !current.main && container !== null && isInsideFolder(container, current.path);
    worktrees.push(current);
  });
  return worktrees;
}

async function listBranches(repo: SimpleGit): Promise<{ branches: string[]; remoteBranches: string[] }> {
  const refs = (await repo.raw(['for-each-ref', '--format=%(refname)', 'refs/heads', 'refs/remotes'])).split(/\r?\n/);
  const below = (namespace: string) => refs.filter(ref => ref.startsWith(namespace)).map(ref => ref.slice(namespace.length));
  return {
    branches: below('refs/heads/').slice(0, MAX_LISTED_BRANCHES),
    remoteBranches: below('refs/remotes/').filter(ref => !ref.endsWith('/HEAD')).slice(0, MAX_LISTED_BRANCHES),
  };
}

/** Git state of a project folder, or null when the folder is not a repository. */
export async function readProjectGit(dir: string): Promise<ProjectGitStatus | null> {
  // One folder after the other: while Git starts, everything else FLUJO does waits.
  return await isInRepository(dir) ? runInWriteChain('project-git', () => readRepository(dir)) : null;
}

/** Learns only on which branch a folder is. Git looks at no file for that, so it starts none of the programs a repository may name. */
export async function readBranch(dir: string): Promise<void> {
  const branch = await isInRepository(dir) ? await runInWriteChain('project-git', () => git(dir).raw(['branch', '--show-current'])) : '';
  rememberBranches([{ path: dir, branch: branch.trim() || null }]);
}

async function readRepository(dir: string): Promise<ProjectGitStatus | null> {
  const repoRoot = await resolveRepoRoot(dir);
  if (!repoRoot) return null;
  const repo = git(repoRoot);
  try {
    const [status, branches, worktreeOutput] = await Promise.all([
      readWorkingTreeStatus(repo),
      listBranches(repo),
      repo.raw(['worktree', 'list', '--porcelain']),
    ]);
    const result = {
      repoRoot,
      branch: status.branch,
      head: status.head,
      changes: status.changes,
      upstream: status.upstream,
      ahead: status.ahead,
      behind: status.behind,
      ...branches,
      ...(status.branch && !branches.branches.includes(status.branch)
        ? { branches: [status.branch, ...branches.branches] }
        : {}),
      worktrees: parseWorktreeList(worktreeOutput),
    };
    rememberBranches([...result.worktrees, { path: repoRoot, branch: status.branch }, { path: dir, branch: status.branch }]);
    return result;
  } catch (error) {
    throw gitFailure(error);
  }
}

async function requireRepo(dir: string): Promise<{ repoRoot: string; repo: SimpleGit; mutate: SimpleGit }> {
  const repoRoot = await resolveRepoRoot(dir);
  if (!repoRoot) throw new ProjectGitError('NOT_A_REPOSITORY', `${dir} is not inside a Git repository.`);
  return { repoRoot, repo: git(repoRoot), mutate: git(repoRoot, true) };
}

/** Validate a branch name with Git's own rules; never lets an option through. */
async function assertBranchName(repo: SimpleGit, branch: unknown): Promise<string> {
  if (!isSafeBranchName(branch)) throw new ProjectGitError('INVALID_BRANCH', 'Enter a valid branch name.');
  const name = (branch as string).trim();
  try {
    await repo.raw(['check-ref-format', '--branch', name]);
  } catch {
    throw new ProjectGitError('INVALID_BRANCH', `"${name}" is not a valid branch name.`);
  }
  return name;
}

/**
 * Check out an existing branch in `dir`. A remote-only branch (`origin/x` given
 * as `x`) is created as a tracking branch by Git's own `switch` guessing.
 * Refuses a dirty tree so uncommitted work never silently follows the switch.
 */
export async function switchProjectBranch(dir: string, branch: unknown): Promise<void> {
  const { repoRoot, repo, mutate } = await requireRepo(dir);
  const name = await assertBranchName(repo, branch);
  const status = await readWorkingTreeStatus(repo).catch(error => { throw gitFailure(error); });
  if (status.changes > 0) {
    throw new ProjectGitError(
      'DIRTY_WORKTREE',
      `This folder has ${status.changes} uncommitted change(s). Commit or stash them first, or open "${name}" in a new worktree.`,
      { count: status.changes, branch: name },
    );
  }
  try {
    await mutate.raw(['switch', name]);
  } catch (error) {
    throw gitFailure(error);
  }
  rememberBranches([{ path: repoRoot, branch: name }, { path: dir, branch: name }]);
}

/** Create a branch from the current HEAD and switch to it; changes carry over. */
export async function createProjectBranch(dir: string, branch: unknown): Promise<void> {
  const { repoRoot, repo, mutate } = await requireRepo(dir);
  const name = await assertBranchName(repo, branch);
  try {
    await mutate.raw(['switch', '-c', name]);
  } catch (error) {
    throw gitFailure(error);
  }
  rememberBranches([{ path: repoRoot, branch: name }, { path: dir, branch: name }]);
}

/** Folder-safe slug for a branch name (`feat/login` → `feat-login`). */
export function worktreeSlug(branch: string): string {
  return branch.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^[.-]+|[.-]+$/g, '') || 'worktree';
}

/**
 * Where FLUJO creates worktrees for a repository: a `<repo>.worktrees` folder
 * beside the main checkout, so worktrees never nest inside the repository.
 */
export function worktreeContainerFor(mainCheckout: string): string {
  const resolved = path.resolve(mainCheckout);
  return path.join(path.dirname(resolved), `${path.basename(resolved)}.worktrees`);
}

/**
 * Add a worktree for `branch`. With `createBranch` the branch is created from
 * the current HEAD; otherwise an existing (local or remote) branch is used.
 * Returns the new worktree's path.
 */
export async function addProjectWorktree(
  dir: string,
  branch: unknown,
  createBranch: boolean,
): Promise<string> {
  const { repoRoot, repo, mutate } = await requireRepo(dir);
  const name = await assertBranchName(repo, branch);
  let worktrees: ProjectWorktree[];
  try {
    worktrees = parseWorktreeList(await repo.raw(['worktree', 'list', '--porcelain']));
  } catch (error) {
    throw gitFailure(error);
  }
  const main = worktrees.find(worktree => worktree.main)?.path ?? repoRoot;
  const target = path.join(worktreeContainerFor(main), worktreeSlug(name));
  try {
    await fs.access(target);
    throw new ProjectGitError('WORKTREE_EXISTS', `${target} already exists.`, { folder: target });
  } catch (error) {
    if (error instanceof ProjectGitError) throw error;
  }
  await fs.mkdir(path.dirname(target), { recursive: true });
  try {
    await mutate.raw(createBranch
      ? ['worktree', 'add', '-b', name, target]
      : ['worktree', 'add', target, name]);
  } catch (error) {
    throw gitFailure(error);
  }
  const checkedOut = createBranch ? name : (await git(target).raw(['branch', '--show-current']).catch(() => '')).trim() || null;
  rememberBranches([{ path: target, branch: checkedOut }]);
  return path.resolve(target);
}

/** Remove a linked worktree. Never forces: Git refuses when it has changes. */
export async function removeProjectWorktree(dir: string, worktreePath: string): Promise<void> {
  const { repo, mutate } = await requireRepo(dir);
  let worktrees: ProjectWorktree[];
  try {
    worktrees = parseWorktreeList(await repo.raw(['worktree', 'list', '--porcelain']));
  } catch (error) {
    throw gitFailure(error);
  }
  const target = worktrees.find(worktree => sameFilesystemPath(worktree.path, worktreePath));
  // Other tools' worktrees (and the main checkout) are never FLUJO's to remove.
  if (!target || !target.managed) {
    throw new ProjectGitError('NOT_A_WORKTREE', `${worktreePath} is not a worktree FLUJO created for this repository.`);
  }
  try {
    await mutate.raw(['worktree', 'remove', target.path]);
  } catch (error) {
    throw gitFailure(error);
  }
  forgetBranch(target.path);
}

/** Where git keeps everything of the repository a folder belongs to. */
const repositoryOf = async (folder: string): Promise<string> =>
  canonicalRealpath((await git(folder).revparse(['--path-format=absolute', '--git-common-dir'])).trim());

/**
 * Whether `candidate` is the checkout of `project` or one of its worktrees.
 * Only lists worktrees (no status), so it stays cheap on large repositories.
 * The list is a file of the project, so the folder itself has to say the same.
 */
/** Whether Git can tell the separate copies of a project now. One without Git has none. */
export async function canTellCopies(project: string): Promise<boolean> {
  const hasGit = await fs.access(path.join(project, '.git')).then(() => true, () => false);
  return !hasGit || git(project).raw(['worktree', 'list', '--porcelain']).then(() => true, () => false);
}

export async function isProjectCheckout(project: string, candidate: string): Promise<boolean> {
  if (sameFilesystemPath(project, candidate)) return true;
  try {
    const worktrees = parseWorktreeList(await git(project).raw(['worktree', 'list', '--porcelain']));
    if (!worktrees.some(worktree => sameFilesystemPath(worktree.path, candidate))) return false;
    const [ofProject, ofCandidate] = await Promise.all([project, candidate].map(repositoryOf));
    return sameFilesystemPath(ofProject, ofCandidate);
  } catch {
    return false;
  }
}
