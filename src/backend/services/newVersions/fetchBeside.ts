import { randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { installedVersion, launcherOf, versionsFolder } from '../../../../bin/versions.mjs';
import { diskSpace, diskSpaceToKeepFree } from '@/backend/services/storageCare/diskSpace';
import type { NewestVersion } from '@/shared/types/newVersions';
import { createLogger } from '@/utils/logger';
import { getDataDir } from '@/utils/paths';
import { gitCopy } from './installation';
import { endPrograms, RenewalFailure, runGit, runNpm, runProgram, throwIfEnded } from './programs';
import { removeWithRetry } from '@/utils/transientFileRetry';

const log = createLogger('backend/services/newVersions/fetchBeside');

const QUIET_INSTALL = ['--no-audit', '--no-fund', '--loglevel=error'];

/** Looks now and then while the work goes on. A look that finds no room or no network ends the work. */
function watched<T>(work: Promise<T>, everyMs: number, look: () => Promise<unknown>): Promise<T> {
  const done = new AbortController();
  void (async () => {
    while (!done.signal.aborted) {
      const failure = await look().then(() => undefined, RenewalFailure.from);
      if (!done.signal.aborted && (failure?.reason === 'noSpace' || failure?.reason === 'offline')) endPrograms(failure);
      await sleep(everyMs, undefined, { signal: done.signal }).catch(() => undefined);
    }
  })();
  return work.finally(() => done.abort());
}

const LOOK_AT_NETWORK_MS = 15_000;

/** Without a network npm would try each of several hundred files again and again, for a quarter of an hour. */
const installPackages = (args: string[], folder: string, node?: string) =>
  watched(runNpm([...args, ...QUIET_INSTALL], folder, node), LOOK_AT_NETWORK_MS, () => runNpm(['ping', '--fetch-timeout=30000', '--loglevel=error'], folder, node));

/** The Node.js the new version runs with: this one, or another one that its own updater fetches and names. */
async function nodeFor(root: string): Promise<string> {
  const updater = path.join(root, 'bin', 'node-runtime-update.mjs');
  const said = await runProgram(process.execPath, [updater, '-p', '`node=${process.execPath}`', '--update-node'], root);
  return /^node=(.+)$/m.exec(said)?.[1] ?? process.execPath;
}

/** Without its browser the new version works all the same: the browser tool fetches it later or says what is missing. */
async function fetchBrowser(script: string, cwd: string, node: string): Promise<void> {
  await runProgram(node, [script], cwd, node, { FLUJO_SKIP_PATCHRIGHT_DOWNLOAD: process.env.FLUJO_SKIP_PATCHRIGHT_DOWNLOAD ?? '0' })
    .catch(error => log.warn('The browser of the browser tool could not be fetched', error));
}

async function fetchPackage(version: string, folder: string): Promise<string> {
  await fs.mkdir(folder, { recursive: true });
  await fs.writeFile(path.join(folder, 'package.json'), '{"private":true}');
  await installPackages(['install', `flujo-ai@${version}`, '--prefix', folder, '--global=false', '--save-exact'], folder);
  const root = path.join(folder, 'node_modules', 'flujo-ai');
  await fetchBrowser(path.join(folder, 'node_modules', '@mario.andreschak', 'mcp-browser', 'scripts', 'install-browser.mjs'), folder, await nodeFor(root));
  return root;
}

async function fetchSource(revision: string, folder: string): Promise<string> {
  await fs.mkdir(path.dirname(folder), { recursive: true });
  await runGit(['worktree', 'add', '--quiet', '--detach', folder, revision], gitCopy());
  const node = await nodeFor(folder);
  await installPackages(['ci', '--include=dev'], folder, node);
  await runNpm(['run', 'build'], folder, node);
  await fetchBrowser(path.join(folder, 'mcp-servers', 'browser', 'scripts', 'install-browser.mjs'), folder, node);
  return folder;
}

/** Anything else in the versions folder is the person's. */
const MADE_HERE = /^\d+\.\d+\.\d+\S*-[0-9a-f]{6}$/;
export const folderFor = (version: string) => `${version}-${randomBytes(3).toString('hex')}`;

const LOOK_AT_ROOM_MS = 250;

/** Chats go on working while a version is fetched, and what they say has to be saved: the last room on the disk is theirs. */
async function leaveRoomForChats(): Promise<void> {
  const [{ free }, wanted] = await Promise.all([diskSpace(), diskSpaceToKeepFree()]);
  if (free < wanted / 5) throw new RenewalFailure('noSpace', '');
}

/** Fetches a version completely into a folder of its own. The running one is not touched. Gives its place in the versions folder. */
export async function fetchBeside({ version, revision }: NewestVersion, name: string): Promise<string> {
  const dataRoot = getDataDir();
  const folder = path.join(versionsFolder(dataRoot), name);
  const root = await watched(revision ? fetchSource(revision, folder) : fetchPackage(version, folder), LOOK_AT_ROOM_MS, leaveRoomForChats);
  throwIfEnded();
  const place = path.relative(versionsFolder(dataRoot), root);
  const fetched = installedVersion(root);
  if (fetched.version !== version || !fetched.build || !await fs.access(launcherOf(dataRoot, place)).then(() => true, () => false)) {
    throw new RenewalFailure('notReady', `FLUJO ${version} was not fetched completely.`);
  }
  return place;
}

/** A folder something still holds open is removed after the next start. */
export async function removeVersions(names: string[]): Promise<void> {
  if (names.length === 0) return;
  for (const name of names) {
    await removeWithRetry(path.join(versionsFolder(getDataDir()), name))
      .catch(error => log.info(`The files of ${name} are still in use and are removed later`, error));
  }
  if (process.env.FLUJO_GIT_COPY) await runGit(['worktree', 'prune'], gitCopy()).catch(() => undefined);
}

/** Removes the versions FLUJO fetched, except those these places lie in. */
export async function removeVersionsExcept(places: Array<string | undefined>): Promise<void> {
  const kept = places.map(place => place?.split(path.sep)[0]);
  const folders = await fs.readdir(versionsFolder(getDataDir())).catch(() => []);
  await removeVersions(folders.filter(name => MADE_HERE.test(name) && !kept.includes(name)));
}
