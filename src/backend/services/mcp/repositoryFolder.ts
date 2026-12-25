import fs from 'fs/promises';
import path from 'path';
import { simpleGit } from 'simple-git';
import { normalizedRemoteUrl } from '@/utils/git/validation';
import { getAppDir } from '@/utils/paths';
import { canonicalRealpath } from '@/utils/realpath';
import { replaceFileWithRetry } from '@/utils/transientFileRetry';
import { getWorkspaceDataDir, remapLegacyDefaultWorkspaceReference } from '@/utils/workspace';

/** Git ends when nothing arrives any more. A long download that goes on says so all the time. */
const gitIn = (baseDir?: string, abort?: AbortSignal) => simpleGit({ ...(baseDir ? { baseDir } : {}), abort, timeout: { block: 120_000 }, progress: () => undefined });

const turns = new Map<string, Promise<unknown>>();

/** Whatever changes the files of one folder goes one after the other. */
export function inTurn<Result>(folder: string, work: () => Promise<Result>): Promise<Result> {
  const result = (turns.get(folder) ?? Promise.resolve()).then(work);
  const turn = result.catch(() => undefined).finally(() => { if (turns.get(folder) === turn) turns.delete(folder); });
  turns.set(folder, turn);
  return result;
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
    return (await simpleGit({ baseDir: savePath, timeout: { block: 15000 } }).revparse(['--show-toplevel'])).trim() || null;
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
export async function downloadNews(repoRoot: string, { tag, signal }: { tag?: string; signal?: AbortSignal } = {}): Promise<string> {
  const git = gitIn(repoRoot, signal);
  const branch = (await git.revparse(['--abbrev-ref', 'HEAD'])).trim() || 'HEAD';
  // The news know nothing of the state before them, which would look like the person's own work then.
  if (!await isOnlyHere(git)) await git.raw(['update-ref', BROUGHT, 'HEAD']);
  // Downloads are shallow, where a plain `git pull` misbehaves.
  await git.raw(['fetch', '--depth', '1', 'origin', branch === 'HEAD' && tag ? tag : branch]);
  return (await git.revparse(['FETCH_HEAD'])).trim();
}

/**
 * Puts downloaded news in place. Files Git does not know, like .env, stay. What the person changed in the others, or
 * committed, is kept in the branch `keptAs`.
 */
export async function putNewsInPlace(repoRoot: string, news: string): Promise<RepositoryUpdate> {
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
  isNew?: boolean;
}

/** Nothing when the folder holds another repository. */
async function downloadInto(folder: string, repoUrl: string, branch?: string, signal?: AbortSignal): Promise<Download | undefined> {
  const here = await canonicalRealpath(folder).catch(() => undefined);
  if (here) {
    const repoRoot = await resolveRepoRoot(here);
    const isRepository = repoRoot !== null && await canonicalRealpath(repoRoot) === here && !isFlujoAppRepo(repoRoot);
    const hasCommit = isRepository && await gitIn(here).revparse(['HEAD']).then(() => true, () => false);
    if (hasCommit) return await holds(here, repoUrl, branch) ? { folder, news: await downloadNews(here, { tag: branch, signal }) } : undefined;
    const hasFiles = (await fs.readdir(here)).some(name => name !== '.git');
    if (hasFiles) return { folder };
  }
  const unfinished = `${folder}.unfinished`;
  await fs.rm(unfinished, { recursive: true, force: true });
  try {
    await gitIn(undefined, signal).clone(repoUrl, unfinished, { '--depth': 1, ...(branch ? { '--branch': branch } : {}) });
  } catch (error) {
    await fs.rm(unfinished, { recursive: true, force: true }).catch(() => undefined);
    throw error;
  }
  await fs.rm(folder, { recursive: true, force: true });
  await replaceFileWithRetry(unfinished, folder, { label: 'finish the download of an app' });
  return { folder, isNew: true };
}

/**
 * Downloads a repository, or only the newest state of the one that was downloaded earlier. A folder that somebody filled
 * otherwise stays as it is. When another repository is in the wanted folder, the next free one is taken.
 */
export async function downloadRepository(repoUrl: string, wanted: string, branch?: string, signal?: AbortSignal): Promise<Download> {
  await fs.mkdir(path.dirname(wanted), { recursive: true });
  const parent = await canonicalRealpath(path.dirname(wanted));
  for (let number = 1; ; number += 1) {
    const folder = number === 1 ? wanted : `${wanted}-${number}`;
    const download = await inTurn(path.join(parent, path.basename(folder)), () => downloadInto(folder, repoUrl, branch, signal));
    if (download) return download;
  }
}
