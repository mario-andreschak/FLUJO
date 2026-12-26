import { readdir, rm } from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';
import { isPortFree } from './launcher-port.mjs';
import { readJson } from './versions.mjs';

/**
 * Every FLUJO at work keeps a note in its data folder, named after the number that marks its programs (src/backend/ownPrograms.ts).
 * @typedef {{ owner: { pid: number }, group?: number, port?: string }} RunningNote
 */

/** @param {string} dataRoot */
export const notesFolder = (dataRoot) => path.join(dataRoot, 'running');
/** @param {string} dataRoot @param {string} run */
export const noteOf = (dataRoot, run) => path.join(notesFolder(dataRoot), `${run}.json`);

/** Nothing of that FLUJO is left. @param {string} dataRoot @param {string} run */
export const removeNote = (dataRoot, run) => rm(noteOf(dataRoot, run), { force: true }).catch(() => {});

/** @param {string} dataRoot */
export async function notedRuns(dataRoot) {
  const files = await readdir(notesFolder(dataRoot)).catch(() => /** @type {string[]} */ ([]));
  return files.filter((file) => file.endsWith('.json')).map((file) => path.parse(file).name);
}

/** @param {number} pid */
export function processRuns(pid) {
  try { return process.kill(pid, 0); }
  catch (error) { return /** @type {NodeJS.ErrnoException} */ (error).code === 'EPERM'; }
}

/**
 * Where a FLUJO works with this data folder, however it may be reached. A killed one leaves its note behind, and its number
 * can belong to another program by now, so its port has to be in use too.
 * @param {string} dataRoot @param {(pid: number) => boolean} [runs]
 */
export async function notedPort(dataRoot, runs = processRuns) {
  for (const run of await notedRuns(dataRoot)) {
    const note = /** @type {RunningNote | undefined} */ (await readJson(noteOf(dataRoot, run)));
    if (note?.port && runs(note.owner?.pid) && !await isPortFree(note.port)) return note.port;
  }
  return undefined;
}
