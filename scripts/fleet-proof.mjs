// What the real Fleet checks (fleet-routes-check, fleet-two-machines, fleet-cloud-real) share for their output: one
// printed line per piece of text from a FLUJO, and a private proof folder that does not pile up.
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

/**
 * Text from a FLUJO as one printed line. Line breaks and other control characters show as \n, \r, \u001b and so on,
 * so an answer can never start a line of its own and fake another check's PASS. Backslashes and quote marks stay as
 * they are, so a Windows path prints as C:\Users\..., not C:\\Users\\....
 */
export function oneLine(text) {
  return JSON.stringify(String(text).replace(/[\u007f-\u009f\u2028\u2029]/g, ' ')).slice(1, -1).replace(/\\(["\\])/g, '$1');
}

/** A path on `place`, never an address: it starts with one slash and no backslash. */
export function pathOn(place, value) {
  if (typeof value !== 'string' || !/^\/(?![/\\])/.test(value)) throw new Error(`${oneLine(String(value).slice(0, 80))} is not a path on ${place}`);
  return value;
}

/**
 * Where a check keeps its proof: `given` (--proof-dir) when there is one, otherwise a new private folder in the
 * temporary folder (a fixed name there could be made first by anyone on the computer).
 */
export async function proofFolder(given, name) {
  if (given) {
    const dir = path.resolve(given);
    await mkdir(dir, { recursive: true });
    return { dir, made: false };
  }
  return { dir: await mkdtemp(path.join(os.tmpdir(), `${name}-`)), made: true };
}

/**
 * Ends a run's proof folder: a private folder of a run where every check passed is removed, so they do not pile up
 * run after run; a folder given with --proof-dir, or one from a failed run, stays for a look. Says what it did.
 */
export async function settleProofFolder(folder, passed) {
  if (!folder.made) return `Proof kept in ${folder.dir}`;
  if (!passed) return `Proof kept in ${folder.dir} (some checks failed; remove the folder when done with it)`;
  try {
    await rm(folder.dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
    return `Every check passed, so the proof folder ${folder.dir} was removed (--proof-dir <folder> keeps it)`;
  } catch (error) {
    return `Could not remove the proof folder ${folder.dir}: ${oneLine(error instanceof Error ? error.message : error)}`;
  }
}
