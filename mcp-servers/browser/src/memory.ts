import { readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';

const MB = 1024 * 1024;
/** Measured in a container: with less, FLUJO and a browser with one page stand still or are ended. */
const ENOUGH_WITH_A_BROWSER = 768 * MB;
const LOOKS_AGAIN_MS = 100;

/** What to say when the browser does not work on a computer, or in a container, with too little memory for it. */
export function tooLittleMemory(): string | undefined {
  const memory = Math.min(os.totalmem(), process.constrainedMemory() || Infinity);
  if (memory >= ENOUGH_WITH_A_BROWSER) return undefined;
  return `The reason is probably memory: FLUJO has ${Math.round(memory / MB)} MB here, and needs 2 GB to work with the browser. Give the container or the computer more memory.`;
}

async function markPrograms(): Promise<void> {
  const started = await readFile(`/proc/self/task/${process.pid}/children`, 'utf8').catch(() => '');
  await Promise.all(started.split(' ').filter(Boolean).map(program => writeFile(`/proc/${program}/oom_score_adj`, '900').catch(() => undefined)));
}

/** When memory runs out, Linux ends one program. The browser is marked for that, so that it is not FLUJO. */
export async function launchToBeEndedFirst<T>(launch: () => Promise<T>): Promise<T> {
  if (process.platform !== 'linux') return launch();
  const marking = setInterval(() => void markPrograms(), LOOKS_AGAIN_MS);
  try {
    return await launch();
  } finally {
    clearInterval(marking);
    await markPrograms();
  }
}
