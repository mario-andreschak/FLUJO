import { spawn, type ChildProcess } from 'child_process';
import { promises as fs } from 'fs';
import { signalProgram, type ProcessTree, type Program } from '../../../bin/process-tree.mjs';
import { createLogger } from '@/utils/logger';

const log = createLogger('utils/process/killProcessTree');

function isProcessGroupAlive(pgid: number): boolean {
  try {
    process.kill(-pgid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/**
 * Terminate a shell-wrapped child process AND its entire subtree, cross-platform.
 *
 * A command spawned with `shell: true` has the shell wrapper (`cmd.exe` / `/bin/sh`)
 * as its immediate child, so `child.kill()` only signals that wrapper and leaves
 * everything the shell launched running as orphans. This kills the whole tree:
 *
 *  - **Windows:** `taskkill /pid <pid> /T /F` walks the process tree and force-kills it.
 *  - **POSIX:**   signals the child's PROCESS GROUP (negative pid). This requires the
 *                 child to have been spawned with `detached: true` so it is the group
 *                 leader; then `SIGTERM` reaches every descendant, escalating to
 *                 `SIGKILL` after a short grace window if the group is still alive.
 *
 * @returns a cleanup function that clears the pending SIGKILL escalation timer once
 *          nothing of the group is left. Call it from the child's `close`/`exit` handler:
 *          a shell often ends before the programs it started, so those still get their
 *          SIGKILL. On Windows / spawn-failure it is a harmless no-op.
 */
export function killProcessTree(
  child: ChildProcess,
  graceMs = 2000,
): () => void {
  const pid = child.pid;
  if (pid === undefined) {
    // spawn failed or never produced a pid — nothing to terminate.
    return () => { /* no-op */ };
  }

  if (process.platform === 'win32') {
    try {
      const killer = spawn('taskkill', ['/pid', String(pid), '/T', '/F']);
      // The target may already be gone; never let taskkill's own failure surface.
      killer.on('error', (err) => log.debug(`taskkill failed for pid ${pid}: ${err.message}`));
    } catch (err) {
      log.debug(`taskkill spawn threw for pid ${pid}: ${err instanceof Error ? err.message : String(err)}`);
    }
    return () => { /* no escalation timer on Windows */ };
  }

  // POSIX: signal the whole process group (leader was spawned detached), so every
  // descendant of the shell wrapper is terminated, not just the wrapper itself.
  try {
    process.kill(-pid, 'SIGTERM');
  } catch {
    /* ESRCH: the group is already gone */
  }

  const escalation = setTimeout(() => {
    try {
      process.kill(-pid, 'SIGKILL');
    } catch {
      /* already gone */
    }
  }, graceMs);
  // Don't let the escalation backstop keep the process alive on its own.
  escalation.unref?.();

  return () => { if (!isProcessGroupAlive(pid)) clearTimeout(escalation); };
}

/**
 * Linux: true when every process left in the group has already exited and only
 * waits to be collected by its parent (state Z). In a container whose first
 * process is not an init, nothing ever collects it, so it stays in the group.
 */
async function onlyExitedMembersLeft(pgid: number): Promise<boolean> {
  if (process.platform !== 'linux') return false;
  let exitedMembers = 0;
  for (const entry of await fs.readdir('/proc').catch((): string[] => [])) {
    if (!/^\d+$/.test(entry)) continue;
    const stat = await fs.readFile(`/proc/${entry}/stat`, 'utf8').catch(() => '');
    // "pid (name) state parent group ..."; the name may contain spaces and brackets.
    const [state, , group] = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
    if (Number(group) !== pgid) continue;
    if (state !== 'Z' && state !== 'X') return false;
    exitedMembers++;
  }
  return exitedMembers > 0;
}

/** Looks until `isOver`, at least once and for at most `milliseconds`. */
async function overWithin(milliseconds: number, isOver: () => Promise<boolean>): Promise<boolean> {
  const deadline = Date.now() + milliseconds;
  for (let pauseMs = 20; !await isOver(); pauseMs = Math.min(pauseMs * 2, 200)) {
    if (Date.now() >= deadline) return false;
    await new Promise((resolve) => setTimeout(resolve, pauseMs));
  }
  return true;
}

/** Waits until none of the tree's programs that `counts` runs any more; false when one still runs after `milliseconds`. */
export function treeProgramsEnd(tree: ProcessTree, milliseconds: number, counts: (program: Program) => boolean = () => true): Promise<boolean> {
  return overWithin(milliseconds, async () => !(await tree.look()).some(counts));
}

/** Windows has no polite signal: there a program ends at once. */
async function endTree(tree: ProcessTree, graceMs: number, finalWaitMs: number, counts: (program: Program) => boolean = () => true): Promise<boolean> {
  if (process.platform !== 'win32') {
    for (const { pid } of (await tree.look()).filter(counts)) signalProgram(pid, 'SIGTERM');
    if (await treeProgramsEnd(tree, graceMs, counts)) return true;
  }
  await tree.kill(counts);
  return treeProgramsEnd(tree, finalWaitMs, counts);
}

/**
 * End what is left of a POSIX process group after its leader exited, and wait
 * until nothing in it runs any more. A program that exits without stopping the
 * helpers it started leaves them in its group: Codex leaves the git of its
 * plugin sync running. The group keeps its id while any member lives, so the id
 * cannot name another program yet. SIGTERM first, SIGKILL after `graceMs`.
 *
 * Resolves true once nothing in the group runs, and false (logged) when a
 * member still runs `finalWaitMs` after SIGKILL; nothing waits on it after that.
 * Windows has no process groups, so there it resolves true at once.
 */
export async function endProcessGroup(
  pgid: number | undefined,
  options?: { graceMs?: number; finalWaitMs?: number },
): Promise<boolean> {
  if (process.platform === 'win32' || !Number.isSafeInteger(pgid) || pgid! <= 1 || pgid === process.pid) return true;
  const group = -pgid!;
  const graceMs = options?.graceMs ?? 2000;
  const finalWaitMs = options?.finalWaitMs ?? 5000;
  const signal = (name: NodeJS.Signals): boolean => {
    try {
      process.kill(group, name);
      return true;
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === 'EPERM';
    }
  };
  const endedWithin = (milliseconds: number) =>
    overWithin(milliseconds, async () => !isProcessGroupAlive(pgid!) || await onlyExitedMembersLeft(pgid!));
  if (!signal('SIGTERM') || await endedWithin(graceMs)) return true;
  signal('SIGKILL');
  if (await endedWithin(finalWaitMs)) return true;
  log.warn(`Process group ${pgid} still has running members ${finalWaitMs} ms after SIGKILL; no longer waiting for them.`);
  return false;
}

/**
 * Wait for a child process to exit, up to timeoutMs.
 * Resolves true if the process exited (or had already exited), false on timeout.
 */
export function waitForExit(child: ChildProcess, timeoutMs: number): Promise<boolean> {
  if (child.exitCode !== null || child.signalCode !== null) {
    return Promise.resolve(true);
  }
  return new Promise<boolean>((resolve) => {
    const onExit = () => {
      clearTimeout(timer);
      resolve(true);
    };
    const timer = setTimeout(() => {
      child.removeListener('exit', onExit);
      resolve(false);
    }, timeoutMs);
    timer.unref?.();
    child.once('exit', onExit);
  });
}

/** Outcome of an awaited descendant-aware termination (issue #413). */
export interface KillTreeResult {
  /** The child has exited, and nothing in its tree or (POSIX) its process group runs any more. */
  exited: boolean;
  /** True when termination required a signal/taskkill rather than a voluntary exit. */
  forced: boolean;
  /** How long the whole escalation took, in ms. */
  durationMs: number;
  /** The pid we escalated against, when the child ever had one. */
  pid?: number;
}

/**
 * Descendant-aware termination that is AWAITABLE and VERIFIES exit (issue #413).
 *
 * `killProcessTree` is fire-and-forget: it signals the tree and returns a timer
 * canceller, so a caller cannot tell whether the tree actually died before it
 * replaces the connection / releases the port / declares shutdown complete. That
 * ambiguity is exactly what let a replacement MCP connection race a
 * still-running predecessor and what let "shutdown" return while grandchildren
 * were still alive.
 *
 * POSIX: `endProcessGroup` ends the whole group, also when the shell that led it
 * is already gone and a program it started ignores the polite stop. Windows:
 * taskkill /T /F, then wait for the exit. With its `tree`, everything the child
 * started ends on every system, or only what `counts`. Never throws.
 */
export async function killProcessTreeAndWait(
  child: ChildProcess,
  options?: { graceMs?: number; finalWaitMs?: number; tree?: ProcessTree; counts?: (program: Program) => boolean },
): Promise<KillTreeResult> {
  const startedAt = Date.now();
  const graceMs = options?.graceMs ?? 2000;
  const finalWaitMs = options?.finalWaitMs ?? 2000;
  const pid = child.pid;

  if (pid === undefined) {
    // spawn failed or never produced a pid — there is no tree to terminate.
    return { exited: true, forced: false, durationMs: Date.now() - startedAt };
  }

  let exited: boolean;
  if (options?.tree) {
    exited = await endTree(options.tree, graceMs, finalWaitMs, options.counts) && await waitForExit(child, finalWaitMs);
  } else if (process.platform === 'win32') {
    if (child.exitCode !== null || child.signalCode !== null) {
      return { exited: true, forced: false, durationMs: Date.now() - startedAt, pid };
    }
    killProcessTree(child, graceMs);
    exited = await waitForExit(child, graceMs + finalWaitMs);
  } else {
    exited = await endProcessGroup(pid, { graceMs, finalWaitMs }) && await waitForExit(child, finalWaitMs);
  }
  if (!exited) {
    log.warn(`Process tree for pid ${pid} did not exit after forced escalation`);
  }
  return { exited, forced: true, durationMs: Date.now() - startedAt, pid };
}
