import fs from 'node:fs';

/** Whether a program still runs. One that has ended and is only still listed, because its parent did not collect it, does not. */
export function isRunning(pid: number): boolean {
  try { process.kill(pid, 0); } catch { return false; }
  try { return !/^State:\s+Z/m.test(fs.readFileSync(`/proc/${pid}/status`, 'utf8')); } catch { return process.platform !== 'linux'; }
}

/** Ends a program a test left at work. One that ends by itself in this moment is as good. */
export function endIfRunning(pid: number): void {
  try { process.kill(pid, 'SIGKILL'); } catch (error) { if (isRunning(pid)) throw error; }
}
