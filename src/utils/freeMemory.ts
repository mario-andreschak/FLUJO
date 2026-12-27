import { execFile } from 'node:child_process';
import os from 'node:os';
import { promisify } from 'node:util';
// eslint-disable-next-line flujo/no-node-vm -- measureMemory runs no code
import { measureMemory } from 'node:vm';
import { createLogger } from '@/utils/logger';

const run = promisify(execFile);
const log = createLogger('utils/freeMemory');
const ANSWER_WAIT_MS = 5_000;

/**
 * A Mac fills its memory with files it has read and hands it back the moment a program asks. Node counts that as taken:
 * a Mac with 4 GB to spare says 110 MB. Linux and Windows already count it as free.
 */
let handedBackAtOnce = 0;
let measuring: Promise<void> | undefined;

/** The memory `vm_stat` shows as held only by files that are on the disk anyway, or by programs that agreed to lose it. */
export function handedBackBytes(vmStat: string): number {
  const number = (pattern: RegExp) => Number(pattern.exec(vmStat)?.[1] ?? 0);
  const pages = number(/File-backed pages:\s+(\d+)/) + number(/Pages purgeable:\s+(\d+)/) - number(/Pages speculative:\s+(\d+)/);
  return Math.max(0, pages) * number(/page size of (\d+) bytes/);
}

function measure(): Promise<void> {
  if (process.platform !== 'darwin') return Promise.resolve();
  return measuring ??= run('/usr/bin/vm_stat', { timeout: ANSWER_WAIT_MS })
    .then(({ stdout }) => { handedBackAtOnce = handedBackBytes(stdout); })
    .catch(error => { log.debug('This Mac did not say how much memory it can hand back', error); })
    .finally(() => { measuring = undefined; });
}

const lastKnown = () => Math.min(os.totalmem(), process.availableMemory() + handedBackAtOnce);

/** Memory a program can have now. On a Mac the part it hands back is the one measured last; asking starts the next measurement. */
export function freeMemoryBytes(): number {
  void measure();
  return lastKnown();
}

/** Memory a program can have now, measured for this question. */
export async function measuredFreeMemoryBytes(): Promise<number> {
  await measure();
  return lastKnown();
}

const PAUSE_PER_CLEARING = 10;
let clearsAgainFrom = 0;

/**
 * For whoever finds too little memory. What nothing needs any more counts as used until it is cleared away, and a FLUJO
 * in which work waits for memory gives V8 no reason to do that. It runs beside everything else and answers nobody.
 */
export function clearUnusedMemory(): void {
  const began = Date.now();
  if (began < clearsAgainFrom) return;
  clearsAgainFrom = Infinity;
  void measureMemory({ mode: 'summary', execution: 'eager' })
    .catch(error => { log.debug('Memory that nothing needs any more stays until V8 clears it away by itself', error); })
    .finally(() => { clearsAgainFrom = Date.now() + PAUSE_PER_CLEARING * (Date.now() - began); });
}
