import { rm } from 'node:fs/promises';
import { setTimeout as pause } from 'node:timers/promises';

const IN_USE = new Set(['EBUSY', 'EMFILE', 'ENFILE', 'ENOTEMPTY', 'EPERM', 'EACCES']);

/**
 * Removes a folder with everything in it, and a file too. While a program still works in it, the whole folder is tried again.
 * Node's own `maxRetries` tries again at every level: one program deep inside keeps it at work for hours.
 * @param {string} folder @param {{ patienceMs?: number }} [options] @returns {Promise<void>}
 */
export async function removeFolder(folder, { patienceMs = 30_000 } = {}) {
  const until = Date.now() + patienceMs;
  for (let wait = 100; ; wait = Math.min(2 * wait, 2_000)) {
    try {
      return await rm(folder, { recursive: true, force: true });
    } catch (error) {
      if (!IN_USE.has(/** @type {NodeJS.ErrnoException} */ (error).code ?? '') || Date.now() + wait > until) throw error;
    }
    await pause(wait);
  }
}
