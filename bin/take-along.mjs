import { constants, promises as fs } from 'node:fs';
import path from 'node:path';
import { removeFolder } from './remove-folder.mjs';

/**
 * What FLUJO keeps beside each other in its data folder, and so what comes along into another one. The folder can hold more: the
 * program itself in a Git copy, or other things of the person. What only belongs to a running FLUJO stays.
 */
export const DATA_PARTS = ['workspaces', 'accounts', 'keys', 'fleet', 'antigravity', 'versions', '.mcp-server-tasks', '.worker-local-recovery'];

/** Lies in a folder the data is still on its way to, so that nobody takes a part of it for the whole. */
const ON_ITS_WAY = '.flujo-data-on-its-way';

/** @typedef {{ from: string, to: string, stats: import('node:fs').Stats }} File */

const MISSING = new Set(['ENOENT', 'ENOTDIR']);
/** @param {Promise<any>} asked @returns {Promise<any>} nothing when it is not there */
const unlessMissing = (asked) => asked.catch((error) => { if (!MISSING.has(error.code)) throw error; });

/** A copied time can be off by a part of a millisecond. */
const isSame = (/** @type {import('node:fs').Stats} */ one, /** @type {import('node:fs').Stats | undefined} */ other) =>
  other?.isFile() && other.size === one.size && Math.abs(other.mtimeMs - one.mtimeMs) < 2;

/** A link inside the data leads to the same place in the new folder. @param {string} link @param {{ from: string, to: string }} folders */
async function copyLink(link, target, { from, to }) {
  const wanted = await fs.readlink(link);
  const inside = path.isAbsolute(wanted) ? path.relative(from, wanted) : '..';
  const place = inside.startsWith('..') || path.isAbsolute(inside) ? wanted : path.join(to, inside);
  if (await fs.readlink(target).catch(() => undefined) === place) return;
  await fs.rm(target, { recursive: true, force: true });
  const kind = process.platform === 'win32' && await fs.stat(link).then((stats) => stats.isDirectory(), () => false) ? 'junction' : undefined;
  await fs.symlink(place, target, kind);
}

/** @param {string} from @param {string} to @param {File[]} files */
async function prepareFile(from, to, files) {
  const [stats, there] = await Promise.all([fs.lstat(from), fs.lstat(to)].map(unlessMissing));
  if (stats && !isSame(stats, there)) files.push({ from, to, stats });
}

/**
 * Makes the same folders, open to the same people, and finds the files that are not the same yet.
 * @param {string} from @param {string} to @param {number} mode who may open it; FLUJO itself always may
 * @param {{ from: string, to: string }} folders @param {File[]} files
 */
async function prepareFolder(from, to, mode, folders, files) {
  if (path.resolve(from) === folders.to) return;
  const entries = await unlessMissing(fs.readdir(from, { withFileTypes: true }));
  if (!entries) return;
  const openTo = (mode & 0o7777) | 0o700;
  await fs.mkdir(to, { recursive: true, mode: openTo });
  await fs.chmod(to, openTo);
  const names = new Set(entries.map((/** @type {import('node:fs').Dirent} */ { name }) => name));
  for (const left of await fs.readdir(to)) if (!names.has(left)) await fs.rm(path.join(to, left), { recursive: true, force: true });
  for (const entry of entries) {
    const [source, target] = [path.join(from, entry.name), path.join(to, entry.name)];
    if (entry.isSymbolicLink()) await copyLink(source, target, folders);
    else if (entry.isFile()) await prepareFile(source, target, files);
    else if (entry.isDirectory()) {
      const stats = await unlessMissing(fs.lstat(source));
      if (stats) await prepareFolder(source, target, stats.mode, folders, files);
    }
  }
}

/** One that came along before may be read-only, so the new one takes its place. @param {File} file */
async function copyFile({ from, to, stats }) {
  await fs.rm(to, { recursive: true, force: true });
  await fs.copyFile(from, to, constants.COPYFILE_FICLONE);
  await fs.utimes(to, stats.atime, stats.mtime);
}

/** Lists such as the one of the apps, and the one of the phones, name folders inside the data. @param {{ from: string, to: string }} folders */
async function renamePlaces({ from, to }) {
  const inText = (/** @type {string} */ folder) => JSON.stringify(folder).slice(1, -1);
  const old = new RegExp(`${inText(from).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?=["\\\\/])`, 'g');
  const workspaces = path.join(to, 'workspaces');
  const ofWorkspaces = (await unlessMissing(fs.readdir(workspaces)) ?? []).map((/** @type {string} */ workspace) => path.join(workspaces, workspace, 'db'));
  for (const lists of [path.join(to, 'fleet'), ...ofWorkspaces]) {
    for (const name of await unlessMissing(fs.readdir(lists)) ?? []) {
      if (!name.endsWith('.json')) continue;
      const file = path.join(lists, name);
      const text = await fs.readFile(file, 'utf8');
      const renamed = text.replace(old, () => inText(to));
      if (renamed !== text) await fs.writeFile(file, renamed);
    }
  }
}

/** @param {string} folder */
export const isOnItsWay = (folder) => fs.stat(path.join(folder, ON_ITS_WAY)).then(() => true, () => false);

/** Whether FLUJO has its data in this folder. @param {string} folder */
export const holdsData = async (folder) => {
  const hasWorkspaces = await fs.stat(path.join(folder, 'workspaces')).then(() => true, () => false);
  return hasWorkspaces && !await isOnItsWay(folder);
};

/** The way is not finished, and nothing of it stays. @param {string} folder */
export async function dropWhatCame(folder) {
  if (!await isOnItsWay(folder)) return;
  for (const part of DATA_PARTS) await removeFolder(path.join(folder, part));
  await fs.rm(path.join(folder, ON_ITS_WAY), { force: true });
}

/** With this many at once, a launcher is soon done; a FLUJO at work copies one after the other, so that it has the disk for its work. */
const AT_ONCE = 16;

/**
 * Makes the data in `to` the same as in `from`, which stays as it is. Only what is different is copied, so it can be done while
 * FLUJO works and is finished quickly once FLUJO has ended.
 * @param {{ from: string, to: string }} folders
 * @param {{ onProgress: (done: number, all: number) => void, signal: AbortSignal }} [whileWorking] A file that is gone or held by a program can wait then.
 */
export async function takeAlong({ from, to }, whileWorking) {
  const folders = { from: await fs.realpath(from), to: await fs.realpath(to) };
  await fs.writeFile(path.join(folders.to, ON_ITS_WAY), '');
  /** @type {File[]} */
  const files = [];
  const { mode: ofData } = await fs.stat(folders.from);
  for (const part of DATA_PARTS) {
    const [source, target] = [path.join(folders.from, part), path.join(folders.to, part)];
    const stats = await unlessMissing(fs.stat(source));
    if (stats?.isFile()) await prepareFile(source, target, files);
    else if (stats) await prepareFolder(source, target, stats.mode & ofData, folders, files);
  }
  const all = files.reduce((sum, { stats }) => sum + stats.size, 0);
  let done = 0;
  const left = files.values();
  await Promise.all(Array.from({ length: whileWorking ? 1 : AT_ONCE }, async () => {
    for (const file of left) {
      whileWorking?.signal.throwIfAborted();
      try { await copyFile(file); }
      catch (error) { if (!whileWorking || !['ENOENT', 'EBUSY', 'EPERM'].includes(error.code)) throw error; }
      done += file.stats.size;
      whileWorking?.onProgress(done, all);
    }
  }));
  if (whileWorking) return;
  await renamePlaces(folders);
  await fs.rm(path.join(folders.to, ON_ITS_WAY), { force: true });
}
