import type { ChildProcess } from 'node:child_process';
import { createLogger } from '@/utils/logger';
import { killProcessTree } from './killProcessTree';
import { waitWhileProgressing, type ProgressSignal } from '@/utils/progressWait';

const log = createLogger('utils/process/settleChildProcess');

export type ChildExit = Readonly<{ code: number | null; signal: NodeJS.Signals | null }>;

// A child normally closes its pipes the moment it exits, and the SDKs escalate
// their own stop to SIGKILL within 5 s. The floor is three of those windows; a
// machine that needed long to start the child gets proportionally longer.
const QUIET_FLOOR_MS = 15_000;
const QUIET_STARTUP_FACTOR = 5;

/** How long a stopping child may stay silent on this machine before it is ended. */
export function childQuietAllowanceMs(startupMs: number): number {
  return Math.max(QUIET_FLOOR_MS, QUIET_STARTUP_FACTOR * Math.max(0, startupMs));
}

class ChildSettleError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ChildSettleError';
  }
}

/**
 * Waits for a stopping child to exit and close its pipes while it keeps making
 * progress. Once it goes quiet it ends the child's process tree and closes this
 * side of the pipes (a leftover helper may still hold them), then waits once
 * more and gives up with an error. Each step is logged.
 */
export async function settleChildProcess(child: ChildProcess, input: {
  what: string;
  exit: Promise<ChildExit>;
  close: Promise<void>;
  startupMs: number;
  progress: ProgressSignal;
}): Promise<ChildExit> {
  const allowedQuietMs = childQuietAllowanceMs(input.startupMs);
  const settled = Promise.all([input.exit, input.close]).then(([exit]) => exit);
  const first = await waitWhileProgressing(settled, { allowedQuietMs, progress: input.progress });
  if (first.settled) return first.value;

  const exited = child.exitCode !== null || child.signalCode !== null;
  log.warn(`${input.what} made no progress for ${Math.round(first.quietMs / 1000)} s `
    + (exited ? 'after exiting: a leftover helper still holds its output pipes. ' : 'while stopping. ')
    + 'Ending its process tree and closing its pipes.', { pid: child.pid });
  // Windows may already have given an exited child's PID to another process;
  // a POSIX process group keeps its ID for as long as any member lives.
  const cancelEscalation = exited && process.platform === 'win32' ? undefined : killProcessTree(child);
  if (!exited) child.kill('SIGKILL');
  for (const stream of [child.stdin, child.stdout, child.stderr]) stream?.destroy();

  const second = await waitWhileProgressing(settled, { allowedQuietMs, progress: input.progress });
  if (second.settled) {
    cancelEscalation?.();
    log.info(`${input.what} settled after its process tree was ended.`, { pid: child.pid });
    return second.value;
  }
  const message = `${input.what} still did not ${exited ? 'close its pipes' : 'exit'} `
    + `${Math.round(second.quietMs / 1000)} s after its process tree was ended; giving up the wait.`;
  log.error(message, { pid: child.pid });
  throw new ChildSettleError(message);
}
