import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { prepareRealFolder } from '../scripts/canonical-data-root.mjs';
import { nextFreePort, portProblem } from './launcher-port.mjs';
import { holdsData, takeAlong } from './take-along.mjs';
import { readJson, writeJson } from './versions.mjs';

/**
 * What the person chose in Settings for the next start. A value that does not work never keeps FLUJO from starting: it is left
 * out, the one that worked last counts, and the page says so (`FLUJO_START`). The choice itself stays, because a disk or a port
 * can be there again at the next start.
 */
export const SAVED_BEGIN = '# --- FLUJO managed runtime environment ---';
export const SAVED_END = '# --- end FLUJO managed runtime environment ---';

export const USUAL_PORT = '4200';
const PORT = 'FLUJO_PORT';
const FOLDER = 'FLUJO_DATA_DIR';

/**
 * `gone`, `noRights` and `notTaken` are about the folder, the first three about the port, and `notStarted` about everything else.
 * @typedef {'invalid' | 'taken' | 'notAllowed' | 'gone' | 'noRights' | 'notTaken' | 'notStarted'} WhyLeftOut
 * @typedef {{ name: string, value: string, why: WhyLeftOut, detail?: string }} LeftOut
 *
 * How the folder came to its data: it came along from the folder before, it was there already, or FLUJO begins empty.
 * @typedef {'taken' | 'there' | 'empty'} HowFolder
 *
 * What a launcher tells its server. `given` names what was set outside of Settings, which counts first. `usualFolder` is where the
 * data lies as long as nobody chose a folder.
 * @typedef {{ port: string, given: string[], leftOut: LeftOut[], usualFolder: string, how: HowFolder }} Start
 *
 * `last-start.json`, beside the settings: `worked` is what was chosen at the last start that worked, `failed` what FLUJO did not
 * start with, `place` the folder with the data, `folder` the one before it, and `take` says that the data has to come along at the
 * next start.
 * @typedef {{
 *   worked?: Record<string, string>, failed?: Record<string, string>,
 *   place?: string, folder?: { before: string, how: HowFolder, isSaid?: boolean },
 *   take?: { from: string, to: string },
 * }} LastStart
 */

/** @param {string} directory */
export const settingsFile = (directory) => path.join(directory, '.env.local');
/** @param {string} directory */
const lastStartFile = (directory) => path.join(directory, 'last-start.json');

/** @param {string} directory @returns {Promise<LastStart>} */
export const readLastStart = async (directory) => await readJson(lastStartFile(directory)) ?? {};
/** @param {string} directory @param {LastStart} lastStart */
export const writeLastStart = (directory, lastStart) => writeJson(lastStartFile(directory), lastStart);

/** The values FLUJO itself wrote into its settings file. @param {string} contents @returns {Record<string, string>} */
export function savedValues(contents) {
  const begin = contents.indexOf(SAVED_BEGIN);
  const end = contents.indexOf(SAVED_END, begin + SAVED_BEGIN.length);
  if (begin < 0 || end < 0) return {};
  /** @type {Record<string, string>} */
  const values = {};
  for (const line of contents.slice(begin + SAVED_BEGIN.length, end).split(/\r?\n/)) {
    const [, name, written] = line.match(/^([A-Z][A-Z0-9_]*)=(.*)$/) ?? [];
    if (!name) continue;
    const raw = written.trim();
    try { values[name] = raw.startsWith('"') ? JSON.parse(raw) : raw; }
    catch { values[name] = raw; }
  }
  return values;
}

/** @param {string} directory */
function readSaved(directory) {
  try { return savedValues(fs.readFileSync(settingsFile(directory), 'utf8')); }
  catch { return {}; }
}

/** What was set outside of Settings counts first. */
const savedThatCounts = (/** @type {string} */ directory, /** @type {NodeJS.ProcessEnv} */ given) => Object.fromEntries(
  Object.entries(readSaved(directory)).filter(([name]) => given[name] === undefined).map(([name, value]) => [name, value.trim()]).filter(([, value]) => value),
);

/**
 * Reads the settings files into the environment. A dotenv reader takes the `\n` in `C:\new` for a new line, so what FLUJO saved is
 * put in place as it was saved. `given` is the environment before that.
 * @param {{ directory: string, load: () => void, given: NodeJS.ProcessEnv }} options
 */
export function loadSaved({ directory, load, given }) {
  load();
  const saved = savedThatCounts(directory, given);
  Object.assign(process.env, saved);
  return saved;
}

/** Of a folder that worked before, the workspaces must be there: an empty one is the place of a disk that is not connected. */
function openFolder(/** @type {string} */ folder, /** @type {boolean} */ hasWorked) {
  if (!path.isAbsolute(folder) || (hasWorked && !fs.existsSync(path.join(folder, 'workspaces')))) throw new Error(`${folder} is not there.`);
  const real = prepareRealFolder(folder);
  try { fs.rmdirSync(fs.mkdtempSync(path.join(real, '.may-write-'))); }
  catch (error) { if (hasNoRights(error)) throw error; }
  return real;
}

const hasNoRights = (/** @type {any} */ error) => ['EACCES', 'EPERM', 'EROFS'].includes(error?.code);

/** @param {string} folder @param {LastStart} lastStart */
async function folderToStart(folder, /** @type {HowFolder} */ how, { worked, folder: change, take }, /** @type {string} */ usualFolder, /** @type {{ isRunning: (dataRoot: string) => Promise<unknown>, onTaken: () => Promise<void> }} */ { isRunning, onTaken }) {
  /** @type {{ why: WhyLeftOut, detail: string } | undefined} */
  let problem;
  try {
    const real = openFolder(folder, worked?.[FOLDER] === folder);
    if (take?.to !== folder) return { real, how };
    if (await isRunning(take.from)) return { real: openFolder(take.from, true), how };
    try {
      await takeAlong(take);
      await onTaken();
      return { real, how: /** @type {HowFolder} */ ('taken') };
    } catch (error) {
      problem = { why: 'notTaken', detail: /** @type {Error} */ (error).message };
    }
  } catch (error) {
    problem = { why: hasNoRights(error) ? 'noRights' : 'gone', detail: /** @type {Error} */ (error).message };
  }
  for (const other of [take?.from, worked?.[FOLDER], change?.before]) {
    if (!other || other === folder) continue;
    try { return { real: openFolder(other, true), how, problem }; } catch { /* That one is not there either. */ }
  }
  return { real: prepareRealFolder(usualFolder), how, problem };
}

/** @param {string} port @param {string | undefined} worked */
async function portInstead(port, worked) {
  const others = [worked, USUAL_PORT].filter((other) => other !== undefined && other !== port);
  for (const other of others) if (!await portProblem(other)) return /** @type {string} */ (other);
  return nextFreePort(USUAL_PORT);
}

/**
 * Where FLUJO starts: read anew at every start, so that what was chosen while it ran counts.
 * @param {{
 *   directory: string,
 *   load: () => void,
 *   given: NodeJS.ProcessEnv,
 *   givenPort?: string,
 *   usualFolder: string,
 *   isRunning: (dataRoot: string) => Promise<unknown>,
 * }} options `isRunning` says whether a FLUJO works with this folder already. That one is opened then.
 * @returns {Promise<{ dataRoot: string, port: string, start: Start }>}
 */
export async function whereToStart({ directory, load, given, givenPort, usualFolder, isRunning }) {
  const saved = loadSaved({ directory, load, given });
  const lastStart = await readLastStart(directory);
  /** @type {LeftOut[]} */
  const leftOut = [];

  const folder = saved[FOLDER] || process.env[FOLDER]?.trim() || usualFolder;
  /** @type {HowFolder} */
  let how = await holdsData(folder) ? 'there' : 'empty';
  let dataRoot;
  if (saved[FOLDER] || lastStart.take?.to === folder) {
    // Data that is still said to come along would replace what is new in the other folder at the next start.
    const { real, problem, ...came } = await folderToStart(folder, how, lastStart, usualFolder, {
      isRunning, onTaken: () => writeLastStart(directory, { ...lastStart, take: undefined }),
    });
    dataRoot = real;
    how = came.how;
    if (problem) leftOut.push({ name: FOLDER, value: folder, ...problem });
  } else dataRoot = prepareRealFolder(folder);

  let port = givenPort ?? (process.env[PORT]?.trim() || USUAL_PORT);
  if (saved[PORT] && givenPort === undefined) {
    const why = await portProblem(port);
    if (why && !(why === 'taken' && await isRunning(dataRoot))) {
      leftOut.push({ name: PORT, value: port, why });
      port = await portInstead(port, lastStart.worked?.[PORT]);
    }
  }
  const names = [PORT, FOLDER].filter((name) => given[name]?.trim() || (name === PORT && givenPort !== undefined));
  return { dataRoot, port, start: { port, given: names, leftOut, usualFolder, how } };
}

/** What is about more than the place. A token cannot keep FLUJO from starting, and it is not written down a second time. */
const aboutTheProgram = (/** @type {Record<string, string>} */ values) => Object.fromEntries(
  Object.entries(values).filter(([name]) => ![PORT, FOLDER, 'GITHUB_TOKEN'].includes(name)),
);

/**
 * Puts everything else that was chosen in place, without what FLUJO did not start with.
 * @param {{ directory: string, given: NodeJS.ProcessEnv }} options
 * @returns {Promise<{ leftOut: LeftOut[], noteFailure: () => Promise<boolean> }>} `noteFailure`: FLUJO ended before it had started. It answers whether something chosen can be left out at another try.
 */
export async function leaveOutWhatFailed({ directory, given }) {
  const tried = aboutTheProgram(savedThatCounts(directory, given));
  const { worked = {}, failed = {} } = await readLastStart(directory);
  /** @type {LeftOut[]} */
  const leftOut = [];
  for (const [name, value] of Object.entries(tried)) {
    if (failed[name] !== value) continue;
    leftOut.push({ name, value, why: 'notStarted' });
    process.env[name] = worked[name] === value ? '' : worked[name] ?? '';
    delete tried[name];
  }
  return {
    leftOut,
    async noteFailure() {
      const now = await readLastStart(directory);
      const suspects = Object.entries(tried).filter(([name, value]) => now.worked?.[name] !== value);
      if (suspects.length === 0) return false;
      await writeLastStart(directory, { ...now, failed: { ...now.failed, ...Object.fromEntries(suspects) } });
      return true;
    },
  };
}

/** Whoever goes back knows where the data is. @param {LastStart} lastStart @param {{ place: string, how: HowFolder }} here */
const folderNow = ({ place: before, folder }, { place, how }) => ({
  place,
  folder: before === undefined || before === place ? folder : { before, how, ...(folder?.before === place && { isSaid: true }) },
});

/**
 * This start worked with everything that was chosen, except for what was left out.
 * @param {string} directory @param {LeftOut[]} leftOut
 * @param {{ place: string, how: HowFolder }} [here] the folder with the data, unless it was set outside of Settings
 * @returns {Promise<LastStart & { chosen: Record<string, string> }>} `chosen`: what was chosen for this start
 */
export async function noteWhatWorked(directory, leftOut, here) {
  const saved = readSaved(directory);
  const lastStart = await readLastStart(directory);
  const { worked: before = {}, failed = {} } = lastStart;
  const isLeftOut = new Set(leftOut.map(({ name }) => name));
  const worked = { ...saved };
  delete worked.GITHUB_TOKEN;
  for (const name of isLeftOut) {
    delete worked[name];
    if (before[name] && before[name] !== saved[name]) worked[name] = before[name];
  }
  const now = {
    ...lastStart, worked, failed: Object.fromEntries(Object.entries(failed).filter(([name, value]) => saved[name] === value)),
    ...(here && !isLeftOut.has(FOLDER) && folderNow(lastStart, here)),
  };
  if (JSON.stringify(now) !== JSON.stringify(lastStart)) await writeLastStart(directory, now);
  return { ...now, chosen: saved };
}
