import { randomUUID } from 'node:crypto';
import { constants, promises as fs, readFileSync } from 'node:fs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

/** What a FLUJO ends with when it wants to be started again, as the version `start.json` names. */
export const START_AGAIN = 75;

/** What a launcher ends with whose server did not start with a chosen value: the next try leaves that value out. */
export const TRY_AGAIN = 76;

/**
 * A FLUJO that can be started. `place` is where it lies in the versions folder; the installed one has none.
 * @typedef {{ version: string, place?: string }} Version
 *
 * Which FLUJO starts. `installed` is the build that was installed when this was chosen, `other` the version the person can
 * change to without fetching anything, `isNew` says that `use` has not answered yet, for how long it is waited for, and
 * whether it is a way back. `failed` is the version that did not start.
 * @typedef {{
 *   installed: string, use: Version, other?: Version,
 *   isNew?: { patienceMs: number, isBack?: boolean },
 *   failed?: { version: string, detail: string, isBack?: boolean },
 * }} Choice
 */

/** Renewed versions lie beside the installed one, in the data folder: nothing in use is replaced, and no rights are missing. @param {string} dataRoot */
export const versionsFolder = (dataRoot) => path.join(dataRoot, 'versions');

/** @param {string} dataRoot @param {string} place */
export const launcherOf = (dataRoot, place) => path.join(versionsFolder(dataRoot), place, 'bin', 'flujo.mjs');

/** @param {string} file */
export async function readJson(file) {
  try { return JSON.parse(await fs.readFile(file, 'utf8')); }
  catch { return undefined; }
}

/** Another program can hold the file for a moment on Windows. @param {string} file @param {unknown} value */
export async function writeJson(file, value) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const written = `${file}.${process.pid}.${randomUUID()}.tmp`;
  try {
    await fs.writeFile(written, JSON.stringify(value, null, 2), { flag: 'wx' });
    for (let wait = 10; ; wait *= 2) {
      try { return await fs.rename(written, file); }
      catch (error) {
        if (!['EPERM', 'EACCES', 'EBUSY'].includes(/** @type {NodeJS.ErrnoException} */ (error).code ?? '') || wait > 10_000) throw error;
        await delay(wait);
      }
    }
  } catch (error) {
    await fs.rm(written, { force: true }).catch(() => {});
    throw error;
  }
}

/** @param {string} dataRoot */
export const choiceFile = (dataRoot) => path.join(versionsFolder(dataRoot), 'start.json');

/** @param {string} dataRoot @returns {Promise<Choice | undefined>} */
export async function readChoice(dataRoot) {
  const choice = await readJson(choiceFile(dataRoot));
  return typeof choice?.use?.version === 'string' ? choice : undefined;
}

/** @param {string} dataRoot @param {Choice} choice */
export const writeChoice = (dataRoot, choice) => writeJson(choiceFile(dataRoot), choice);

/** @param {string} version */
function partsOf(version) {
  const [plain] = version.split('+');
  const dash = plain.indexOf('-');
  return { numbers: (dash < 0 ? plain : plain.slice(0, dash)).split('.').map(Number), before: dash < 0 ? '' : plain.slice(dash + 1) };
}

/** Negative when `a` is older than `b`, positive when newer, 0 when equal. `1.0.0-beta.2` comes before `1.0.0`. @param {string} a @param {string} b */
export function compareVersions(a, b) {
  const [left, right] = [partsOf(a), partsOf(b)];
  for (let index = 0; index < 3; index += 1) {
    const difference = (left.numbers[index] ?? 0) - (right.numbers[index] ?? 0);
    if (difference !== 0) return difference;
  }
  if (!left.before || !right.before) return Number(!left.before) - Number(!right.before);
  return left.before.localeCompare(right.before, 'en', { numeric: true });
}

/** The heading above what a release or a pull request says to the people who use FLUJO, one line for each change. */
export const FOR_PEOPLE = '## What is new for you';

/** @param {string} text */
export function changesForPeople(text) {
  const [, part = ''] = text.replaceAll('\r', '').split(new RegExp(`^${FOR_PEOPLE}$`, 'm'));
  return part.split(/^#/m)[0].split('\n').filter((line) => /^[*-] /.test(line)).map((line) => line.slice(2).trim());
}

/** The version and the build of the FLUJO in a folder. A build that was never finished has no name. @param {string} root */
export function installedVersion(root) {
  const read = (/** @type {string} */ file) => { try { return readFileSync(path.join(root, file), 'utf8'); } catch { return undefined; } };
  return { version: String(JSON.parse(read('package.json') ?? '{}').version), build: read(path.join('.next', 'BUILD_ID'))?.trim() ?? '' };
}

/** @param {string} file */
const exists = (file) => fs.access(file, constants.R_OK).then(() => true, () => false);

/** @typedef {'npm' | 'npx' | 'setup' | 'git'} InstalledBy */
/** What the person installed, and whether they left it to npx which version that is. @typedef {{ version: string, build: string, by: InstalledBy, isLeftToNpx?: boolean }} Installed */

/**
 * The chosen version, or the installed one when the person installed another build since. A plain `npx flujo-ai` fetches the
 * newest package by itself, so what it holds counts only when it is newer than every version the person has had.
 * @param {{ dataRoot: string, installed: Installed, choice?: Choice }} from
 * @returns {Promise<{ choice?: Choice, version: Version }>}
 */
export async function versionToStart({ dataRoot, installed, choice }) {
  choice ??= await readChoice(dataRoot);
  const own = { version: installed.version };
  if (!choice?.use.place) return { choice, version: own };
  const isNewerThan = (/** @type {Version | undefined} */ version) => !version || compareVersions(installed.version, version.version) > 0;
  const isReplaced = choice.installed !== installed.build
    && (!installed.isLeftToNpx || (isNewerThan(choice.use) && isNewerThan(choice.other)));
  if (isReplaced || !(await exists(launcherOf(dataRoot, choice.use.place)))) return { version: own };
  return { choice, version: choice.use };
}
