import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { compareVersions } from '../../../../bin/versions.mjs';
import type { NewestVersion, ReleaseNotes } from '@/shared/types/newVersions';
import { createLogger } from '@/utils/logger';
import { getAppDir, getDataDir } from '@/utils/paths';
import { gitCopy, installationKind, runningVersion } from './installation';
import { RenewalFailure, runGit, runNpm } from './programs';

const log = createLogger('backend/services/newVersions/newest');

const SOURCE = 'https://github.com/mario-andreschak/FLUJO.git';
const OFFICIAL_ORIGIN = /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)mario-andreschak\/flujo(?:\.git)?\/?$/i;
/** A name of FLUJO's own, so the branches of the person stay as they are. */
const NEWEST = 'refs/flujo/newest';
const RELEASES = 'https://api.github.com/repos/mario-andreschak/FLUJO/releases?per_page=100';
const ABOUT_THE_MAKING_OF_FLUJO = /^(?:the )?(?:releases?|pre-merge|tests?|ci|docs?|dependenc|dependabot|build)\b/i;

/** The lines of a release that tell a person something, without who made them and where. */
export function changesIn(notes: string): string[] {
  return notes.split('\n')
    .filter(line => /^[*-] /.test(line))
    .map(line => line.slice(2).replace(/ by @\S+ in https?:\/\/\S+\s*$/, '').replace(/ \(#\d+\)$/, '').trim())
    .filter(change => change && !ABOUT_THE_MAKING_OF_FLUJO.test(change));
}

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
      .map(release => ({ version: release.tag_name.slice(1), changes: changesIn(release.body ?? '') }))
      .filter(({ version }) => compareVersions(version, running) > 0 && compareVersions(version, newest) <= 0)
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
  const emptyStore = await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-new-version-'));
  try {
    return await runNpm(['view', 'flujo-ai@latest', 'version', ...QUICK_ANSWER, `--cache=${emptyStore}`, '--loglevel=error', '--user-agent=FLUJO'], getDataDir());
  } finally {
    await fs.rm(emptyStore, { recursive: true, force: true, maxRetries: 5 }).catch(error => log.debug('A temporary folder stays', error));
  }
}

async function newestPackage(): Promise<NewestVersion | undefined> {
  const answer = await askRegistry();
  const version = /^\d+\.\d+\.\d+\S*$/m.exec(answer)?.[0];
  if (!version) throw new RenewalFailure('notReady', answer);
  if (compareVersions(version, runningVersion().version) <= 0) return undefined;
  return { version, notes: await releaseNotes(version) };
}

const isTrue = (check: Promise<unknown>) => check.then(() => true, () => false);

/** A copy on a branch of the official source follows that branch. Any other copy follows the published versions. */
async function newestSource(): Promise<{ newest?: NewestVersion; hasOwnChanges: boolean } | undefined> {
  const inCopy = (...args: string[]) => runGit(args, gitCopy());
  const inRunning = (...args: string[]) => runGit(args, getAppDir());
  let branch: string;
  try {
    if (!OFFICIAL_ORIGIN.test((await inCopy('config', '--get', 'remote.origin.url')).trim())) return undefined;
    branch = (await inCopy('symbolic-ref', '--quiet', '--short', 'HEAD')).trim();
  } catch { return undefined; }
  try { await inCopy('fetch', '--quiet', '--no-tags', SOURCE, `+refs/heads/${branch}:${NEWEST}`); }
  catch (error) {
    if (RenewalFailure.from(error).reason === 'offline') throw error;
    return undefined;
  }
  const changes = Number(await inRunning('rev-list', '--count', `HEAD..${NEWEST}`));
  if (!changes) return { hasOwnChanges: false };
  const [changed, isBehind, revision, manifest, merged] = await Promise.all([
    inCopy('status', '--porcelain', '--untracked-files=no'),
    isTrue(inCopy('merge-base', '--is-ancestor', 'HEAD', NEWEST)),
    inCopy('rev-parse', NEWEST),
    inCopy('show', `${NEWEST}:package.json`),
    inRunning('log', '--first-parent', '--merges', '--format=* %b%x00', `HEAD..${NEWEST}`),
  ]);
  const { version } = JSON.parse(manifest) as { version: string };
  const said = changesIn(merged.split('\0').map(body => body.trim().split('\n')[0]).join('\n'));
  return {
    newest: { version, revision: revision.trim(), changes, notes: said.length > 0 ? [{ version, changes: said }] : [] },
    hasOwnChanges: Boolean(changed.trim()) || !isBehind,
  };
}

/** What is newer than the running FLUJO. `hasOwnChanges`: the person changed their Git copy, so FLUJO leaves renewing to them. */
export async function findNewest(): Promise<{ newest?: NewestVersion; hasOwnChanges?: boolean }> {
  const source = installationKind() === 'git' ? await newestSource() : undefined;
  return source ?? { newest: await newestPackage() };
}
