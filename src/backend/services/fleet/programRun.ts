import { spawn } from 'node:child_process';
import { killProcessTree } from '@/utils/process/killProcessTree';

/**
 * Runs a short helper program (the tailscale command line) with a bounded wait: past `timeoutMs` its process tree
 * is ended and the answer comes back with `timedOut`, whatever the program does with its pipes.
 */

export interface ProgramResult {
  code: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  /** Set when the program could not be started at all (missing, not allowed). */
  startError?: string;
}

export type ProgramRunner = (program: string, args: readonly string[], options: { timeoutMs: number; env?: NodeJS.ProcessEnv }) => Promise<ProgramResult>;

const MAX_OUTPUT = 1024 * 1024;
const AFTER_KILL_MS = 5_000;

export const runProgram: ProgramRunner = (program, args, { timeoutMs, env }) => new Promise<ProgramResult>(resolve => {
  let stdout = '';
  let stderr = '';
  let timedOut = false;
  let settled = false;
  const finish = (result: Omit<ProgramResult, 'stdout' | 'stderr' | 'timedOut'>) => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    clearTimeout(hardStop);
    resolve({ ...result, stdout, stderr, timedOut });
  };
  let child: ReturnType<typeof spawn>;
  try {
    child = spawn(program, [...args], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], ...(env ? { env } : {}) });
  } catch (error) {
    resolve({ code: null, stdout, stderr, timedOut, startError: error instanceof Error ? error.message : String(error) });
    return;
  }
  child.stdout?.on('data', chunk => { if (stdout.length < MAX_OUTPUT) stdout += String(chunk); });
  child.stderr?.on('data', chunk => { if (stderr.length < MAX_OUTPUT) stderr += String(chunk); });
  child.once('error', error => finish({ code: null, startError: error.message }));
  child.once('close', code => finish({ code }));
  const timer = setTimeout(() => {
    timedOut = true;
    killProcessTree(child);
    child.kill();
  }, timeoutMs);
  timer.unref?.();
  const hardStop = setTimeout(() => {
    for (const stream of [child.stdout, child.stderr]) stream?.destroy();
    finish({ code: child.exitCode });
  }, timeoutMs + AFTER_KILL_MS);
  hardStop.unref?.();
});
