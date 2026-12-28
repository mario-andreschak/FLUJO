import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { changesForPeople, compareVersions, installedVersion } from '../../../../bin/versions.mjs';
import type { NewestVersion, ReleaseNotes } from '@/shared/types/newVersions';
import { createLogger } from '@/utils/logger';
import { getAppDir, getDataDir } from '@/utils/paths';
import { gitCopy, installationKind, runningVersion } from './installation';
import { RenewalFailure, runGit, runNpm } from './programs';
import { removeWithRetry } from '@/utils/transientFileRetry';
import { newFolder } from '@/utils/newFolder';

const log = createLogger('backend/services/newVersions/newest');

const SOURCE = 'https://github.com/mario-andreschak/FLUJO.git';
/** A name of FLUJO's own, so the branches of the person stay as they are. */
const NEWEST = 'refs/flujo/newest';
const RELEASES = 'https://api.github.com/repos/mario-andreschak/FLUJO/releases?per_page=100';

async function releaseNotes(newest: string): Promise<ReleaseNotes[]> {
  try {
    const response = await fetch(RELEASES, {
      headers: { accept: 'application/vnd.github+json', 'user-agent': 'FLUJO' }, cache: 'no-store', signal: AbortSignal.timeout(30_000),
    });
    if (!response.ok) throw new Error(`GitHub answered ${response.status}`);
    const releases = await response.json() as Array<{ tag_name: string; body?: string | null; draft: boolean }>;
    const running = runningVersion().version;
    return releases
      .filter(release => !release.draft && /^v\d/.test(release.tag_name))
      .map(release => ({ version: release.tag_name.slice(1), changes: changesForPeople(release.body ?? '') }))
      .filter(({ version, changes }) => changes.length > 0 && compareVersions(version, running) > 0 && compareVersions(version, newest) <= 0)
      .sort((a, b) => compareVersions(b.version, a.version));
  } catch (error) {
    log.debug('The release notes could not be read', error);
    return [];
  }
}

/** Somebody may be waiting for the answer, and FLUJO asks again by itself within the hour. */
const QUICK_ANSWER = ['--fetch-retries=0', '--fetch-timeout=30000'];

/** Without a network npm answers with what it stored earlier. With an empty store it says that there is no network. */
async function askRegistry(): Promise<string> {
  const emptyStore = await newFolder(path.join(os.tmpdir(), 'flujo-new-version-'));
  try {
    return await runNpm(['view', 'flujo-ai@latest', 'version', ...QUICK_ANSWER, `--cache=${emptyStore}`, '--loglevel=error', '--user-agent=FLUJO'], getDataDir());
  } finally {
    await removeWithRetry(emptyStore).catch(error => log.debug('A temporary folder stays', error));
  }
}

/** The version names the folder it is fetched into, so it can be nothing but a version. */
function versionIn(answer: string): string {
  const version = /^\d+\.\d+\.\d+(?:[-+][\w.+-]+)?$/m.exec(answer)?.[0];
  if (!version) throw new RenewalFailure('notReady', answer);
  return version;
}

async function newestPackage(): Promise<NewestVersion | undefined> {
  const version = versionIn(await askRegistry());
  if (compareVersions(version, runningVersion().version) <= 0) return undefined;
  return { version, notes: await releaseNotes(version) };
}

const inCopy = (...args: string[]) => runGit(args, gitCopy());
const isTrue = (check: Promise<unknown>) => check.then(() => true, () => false);

/** A name the official source does not have is no failure. */
async function fetchOfficial(name: string): Promise<boolean> {
  try {
    await inCopy('fetch', '--quiet', '--no-tags', SOURCE, `+${name}:${NEWEST}`);
    return true;
  } catch (error) {
    if (RenewalFailure.from(error).reason === 'offline') throw error;
    return false;
  }
}

async function newestOnBranch(): Promise<NewestVersion | undefined> {
  const changes = Number(await runGit(['rev-list', '--count', `HEAD..${NEWEST}`], getAppDir()));
  if (!changes) return undefined;
  const [revision, manifest] = await Promise.all([inCopy('rev-parse', NEWEST), inCopy('show', `${NEWEST}:package.json`)]);
  return { version: versionIn((JSON.parse(manifest) as { version: string }).version), revision: revision.trim(), changes, notes: [] };
}

/**
 * A copy on a branch of the official source follows that branch, any other copy the published versions. Whatever is not
 * certainly a state of the official source counts as the person's own work.
 */
async function newestSource(): Promise<{ newest?: NewestVersion; hasOwnChanges: boolean }> {
  const branch = (await inCopy('symbolic-ref', '--quiet', '--short', 'HEAD').catch(() => '')).trim();
  const isFollowed = branch !== '' && await fetchOfficial(`refs/heads/${branch}`);
  const isOfficial = (isFollowed || await fetchOfficial(`refs/tags/v${installedVersion(gitCopy()).version}`))
    && await isTrue(inCopy('merge-base', '--is-ancestor', 'HEAD', NEWEST))
    && await inCopy('status', '--porcelain', '--untracked-files=no').then(changed => !changed.trim(), () => false);
  return { newest: await (isFollowed ? newestOnBranch() : newestPackage()), hasOwnChanges: !isOfficial };
}

/** What is newer than the running FLUJO. `hasOwnChanges`: this Git copy is not only the official source, so FLUJO leaves renewing to the person. */
export const findNewest = async (): Promise<{ newest?: NewestVersion; hasOwnChanges?: boolean }> =>
  installationKind() === 'git' ? newestSource() : { newest: await newestPackage() };
