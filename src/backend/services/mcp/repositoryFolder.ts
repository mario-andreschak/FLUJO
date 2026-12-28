import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'fs/promises';
import path from 'path';
import { setTimeout as delay } from 'node:timers/promises';
import { simpleGit } from 'simple-git';
import { assertHostAccess } from '@/backend/services/accounts/hostAccess';
import { abortable } from '@/utils/abortable';
import { LONG_PATHS } from '@/utils/git/longPaths';
import { normalizedRemoteUrl } from '@/utils/git/validation';
import { getAppDir } from '@/utils/paths';
import { untilProgramEnds, type ProgramWait } from '@/utils/process/untilProgramEnds';
import { canonicalRealpath } from '@/utils/realpath';
import { removeWithRetry, replaceFileWithRetry } from '@/utils/transientFileRetry';
import { getWorkspaceDataDir, remapLegacyDefaultWorkspaceReference } from '@/utils/workspace';

const NOTHING_ARRIVES_MINUTES = 2;
const LEFT_LOCK_MS = 2000;

/** The state FLUJO brought a repository to, in the settings of that repository. */
const AS_BROUGHT = 'flujo.as-brought';

const gitIn = (baseDir: string) => simpleGit({ baseDir, config: [LONG_PATHS], timeout: { block: NOTHING_ARRIVES_MINUTES * 60_000 }, allowConfig: [AS_BROUGHT] });

type GitWait = Pick<ProgramWait, 'signal' | 'onStarted'>;

/** A download by Git. One that goes on says so all the time. When it is ended, all its programs are. */
async function downloadWithGit(folder: string, args: string[], wait: GitWait): Promise<void> {
  await assertHostAccess('github-install');
  wait.signal?.throwIfAborted();
  const git = spawn('git', ['-c', LONG_PATHS, ...args], { cwd: folder, env: { ...process.env, LC_ALL: 'C', GIT_TERMINAL_PROMPT: '0' }, stdio: ['ignore', 'pipe', 'pipe'], detached: process.platform !== 'win32', windowsHide: true });
  let said = '';
  const code = await untilProgramEnds(git, 'git', { ...wait, quietMinutes: NOTHING_ARRIVES_MINUTES, onOutput: text => { said += text; } });
  if (code === 0) return;
  const isProgress = /%|, done\.$|^Cloning into/;
  throw new Error(said.split(/[\r\n]+/).filter(line => line.trim() && !isProgress.test(line.trim())).join('\n') || `git (exit code ${code})`);
}

/**
 * A Git that was cut off leaves its lock files, and every later one refuses to work because of them. One that somebody
 * else runs in the folder right now changes or removes its own meanwhile.
 */
async function removeLeftLocks(repoRoot: string): Promise<void> {
  const gitDir = path.resolve(repoRoot, (await gitIn(repoRoot).revparse(['--git-dir'])).trim());
  const locks = (await fs.readdir(gitDir)).filter(name => name.endsWith('.lock')).map(name => path.join(gitDir, name));
  const changedAt = (lock: string) => fs.stat(lock).then(({ mtimeMs }) => mtimeMs, () => undefined);
  await Promise.all(locks.map(async lock => {
    const before = await changedAt(lock);
    await delay(LEFT_LOCK_MS);
    if (await changedAt(lock) === before) await fs.rm(lock, { force: true, maxRetries: 5, retryDelay: 200 });
  }));
}

const turnHost = globalThis as typeof globalThis & { __flujoRepositoryFolderTurns?: Map<string, Promise<unknown>> };
const turns = turnHost.__flujoRepositoryFolderTurns ??= new Map<string, Promise<unknown>>();

/** Whatever changes the files of one folder goes one after the other. Who waits for its turn can leave. */
export function inTurn<Result>(folder: string, work: () => Promise<Result>, signal?: AbortSignal): Promise<Result> {
  // eslint-disable-next-line flujo/queue-through-helper -- who waits here can leave
  const myTurn = turns.get(folder) ?? Promise.resolve();
  const result = myTurn.then(() => { signal?.throwIfAborted(); return work(); });
  const turn = result.catch(() => undefined).finally(() => { if (turns.get(folder) === turn) turns.delete(folder); });
  turns.set(folder, turn);
  return abortable(myTurn, signal).then(() => result);
}

/** Where the folder in the settings of an app is on this computer. */
export const placeOfFolder = async (rootPath: string): Promise<string> =>
  path.resolve(getWorkspaceDataDir(), await remapLegacyDefaultWorkspaceReference(rootPath, 'mcp-servers'));

/**
 * The repository a folder belongs to, looked for upward as Git does it: an app can stand in a folder of a repository
 * that holds several. Nothing when there is none.
 */
export async function resolveRepoRoot(savePath: string): Promise<string | null> {
  try {
    await fs.access(savePath);
    return (await simpleGit({ baseDir: savePath, config: [LONG_PATHS], timeout: { block: 15000 } }).revparse(['--show-toplevel'])).trim() || null;
  } catch {
    return null;
  }
}

/** An app that stands inside the folder of FLUJO itself must never lead to an update that resets FLUJO's own files. */
export function isFlujoAppRepo(repoRoot: string): boolean {
  const spelled = (folder: string) => path.resolve(folder).replace(/\\/g, '/').toLowerCase();
  return spelled(repoRoot) === spelled(getAppDir());
}

export interface RepositoryUpdate {
  oldSha: string;
  newSha: string;
  /** The branch that holds what the person had changed. */
  keptAs?: string;
}

/** What FLUJO brought last. Commits after it are the person's. */
const BROUGHT = 'refs/flujo/brought';

const isOnlyHere = async (git: ReturnType<typeof gitIn>): Promise<boolean> =>
  (await git.raw(['rev-list', '--max-count=1', 'HEAD', '--not', '--remotes', '--tags', '--glob=refs/flujo/*'])).trim() !== '';

/** Gets the newest state of the branch a repository is on, and changes no file of it. */
export async function downloadNews(repoRoot: string, { tag, ...wait }: { tag?: string } & GitWait = {}): Promise<string> {
  const git = gitIn(repoRoot);
  await removeLeftLocks(repoRoot);
  const branch = (await git.revparse(['--abbrev-ref', 'HEAD'])).trim() || 'HEAD';
  // The news know nothing of the state before them, which would look like the person's own work then.
  if (!await isOnlyHere(git)) await git.raw(['update-ref', BROUGHT, 'HEAD']);
  // Downloads are shallow, where a plain `git pull` misbehaves.
  await downloadWithGit(repoRoot, ['fetch', '--progress', '--depth', '1', '--', 'origin', branch === 'HEAD' && tag ? tag : branch], wait);
  return (await git.revparse(['FETCH_HEAD'])).trim();
}

/**
 * Puts downloaded news in place. Files Git does not know, like .env, stay. What the person changed in the others, or
 * committed, is kept in the branch `keptAs`.
 */
export async function putNewsInPlace(repoRoot: string, news: string): Promise<RepositoryUpdate> {
  await removeLeftLocks(repoRoot);
  const git = gitIn(repoRoot);
  const oldSha = (await git.revparse(['HEAD'])).trim();
  const ownWork = (await git.raw(['stash', 'create'])).trim() || (await isOnlyHere(git) ? oldSha : '');
  const keptAs = ownWork ? `before-update-${ownWork.slice(0, 10)}` : undefined;
  if (keptAs) await git.raw(['branch', '--force', keptAs, ownWork]);
  await git.raw(['reset', '--hard', news]);
  await git.raw(['update-ref', BROUGHT, 'HEAD']);
  return { oldSha, newSha: (await git.revparse(['HEAD'])).trim(), keptAs };
}

/** Brings a downloaded repository to the newest state of the branch it is on. */
export const bringUpToDate = async (repoRoot: string): Promise<RepositoryUpdate> =>
  inTurn(await canonicalRealpath(repoRoot), async () => putNewsInPlace(repoRoot, await downloadNews(repoRoot)));

/** Package managers fill these, and programs use them for what they can make again. */
const MADE_AGAIN = new Set(['node_modules', '.venv', '__pycache__']);

/** Every file and folder with its size and its last change. Git tells nothing about what is in a folder it ignores. */
async function filesIn(root: string, inside = ''): Promise<string[]> {
  const entries = await fs.readdir(path.join(root, inside), { withFileTypes: true });
  const files = await Promise.all(entries.map(async (entry) => {
    const name = path.join(inside, entry.name);
    if (name === '.git') return [];
    if (entry.isDirectory()) return [name, ...MADE_AGAIN.has(entry.name) ? [] : await filesIn(root, name)];
    const { size, mtimeMs } = await fs.lstat(path.join(root, name));
    return [`${name} ${size} ${mtimeMs}`];
  }));
  return files.flat();
}

/** What somebody can change in a repository: its files, commits and branches. */
async function stateOf(repoRoot: string): Promise<string> {
  const git = gitIn(repoRoot);
  const state = await Promise.all([
    git.raw(['rev-parse', 'HEAD']),
    git.raw(['for-each-ref', 'refs/heads', 'refs/stash']),
    filesIn(repoRoot).then((files) => files.sort().join('\n')),
  ]);
  return createHash('sha256').update(state.join('\0')).digest('hex');
}

/** Notes that a repository is as FLUJO downloaded, installed and built it. */
export const rememberAsBrought = async (repoRoot: string): Promise<void> => {
  await gitIn(repoRoot).addConfig(AS_BROUGHT, await stateOf(repoRoot));
};

/** Nobody takes the files away while FLUJO works on them. `rememberAsBrought` ends that. */
export const noteWorkInProgress = async (repoRoot: string): Promise<void> => {
  await gitIn(repoRoot).addConfig(AS_BROUGHT, 'in progress');
};

/** Whether FLUJO downloaded a repository and nobody changed anything in it since. */
export async function isAsBrought(folder: string): Promise<boolean> {
  try {
    if (!(await fs.stat(path.join(folder, '.git'))).isDirectory()) return false;
    const { value } = await gitIn(folder).getConfig(AS_BROUGHT, 'local');
    return value !== null && value === await stateOf(folder);
  } catch {
    return false;
  }
}

/** Whether a folder holds this repository, on the branch that is wanted. Without one that is its main branch. */
async function holds(repoRoot: string, repoUrl: string, branch?: string): Promise<boolean> {
  const git = gitIn(repoRoot);
  const origin = (await git.getConfig('remote.origin.url', 'local')).value ?? '';
  if (normalizedRemoteUrl(origin) !== normalizedRemoteUrl(repoUrl)) return false;
  const current = (await git.revparse(['--abbrev-ref', 'HEAD'])).trim();
  if (branch) return current === branch || current === 'HEAD';
  return (await git.listRemote(['--symref', 'origin', 'HEAD'])).includes(`refs/heads/${current}\tHEAD`);
}

interface Download {
  folder: string;
  /** The repository was there already. This is its newest state, which is not in place yet. */
  news?: string;
}

const COMMIT = /^[0-9a-f]{40}$/i;

/** Nothing when the folder holds another repository. */
async function downloadInto(folder: string, repoUrl: string, branch: string | undefined, wait: GitWait): Promise<Download | undefined> {
  const here = await canonicalRealpath(folder).catch(() => undefined);
  if (here) {
    const repoRoot = await resolveRepoRoot(here);
    const isRepository = repoRoot !== null && await canonicalRealpath(repoRoot) === here && !isFlujoAppRepo(repoRoot);
    const hasCommit = isRepository && await gitIn(here).revparse(['HEAD']).then(() => true, () => false);
    if (hasCommit) return await holds(here, repoUrl, branch) ? { folder, news: await downloadNews(here, { tag: branch, ...wait }) } : undefined;
    const hasFiles = (await fs.readdir(here)).some(name => name !== '.git');
    if (hasFiles) return { folder };
  }
  const unfinished = `${folder}.unfinished`;
  const removeUnfinished = () => removeWithRetry(unfinished);
  await removeUnfinished();
  try {
    await downloadWithGit(path.dirname(folder), ['clone', '--progress', '--depth', '1', ...(branch && !COMMIT.test(branch) ? ['--branch', branch] : []), '--', repoUrl, unfinished], wait);
    if (branch && COMMIT.test(branch)) {
      await downloadWithGit(unfinished, ['fetch', '--progress', '--depth', '1', '--', 'origin', branch], wait);
      await gitIn(unfinished).raw(['checkout', '--detach', 'FETCH_HEAD']);
    }
  } catch (error) {
    await removeUnfinished().catch(() => undefined);
    throw error;
  }
  await rememberAsBrought(unfinished);
  await fs.rm(folder, { recursive: true, force: true });
  await replaceFileWithRetry(unfinished, folder, { label: 'finish the download of an app' });
  return { folder };
}

/**
 * Downloads a repository, or only the newest state of the one that was downloaded earlier. A folder that somebody filled
 * otherwise stays as it is. When another repository is in the wanted folder, the next free one is taken.
 */
export async function downloadRepository(repoUrl: string, wanted: string, branch?: string, wait: GitWait = {}): Promise<Download> {
  await fs.mkdir(path.dirname(wanted), { recursive: true });
  const parent = await canonicalRealpath(path.dirname(wanted));
  for (let number = 1; ; number += 1) {
    const folder = number === 1 ? wanted : `${wanted}-${number}`;
    const download = await inTurn(path.join(parent, path.basename(folder)), () => downloadInto(folder, repoUrl, branch, wait), wait.signal);
    if (download) return download;
  }
}
