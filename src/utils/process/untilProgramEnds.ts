import type { ChildProcess } from 'node:child_process';
import { createLogger } from '@/utils/logger';
import { createProgressSignal, waitWhileProgressing } from '@/utils/progressWait';
import { killProcessTreeAndWait } from './killProcessTree';
import { programAtWork, type StartedProgram } from './programAtWork';

const log = createLogger('utils/process/untilProgramEnds');
const LOOK_FOR_LIFE_EVERY_MS = 60_000;

export interface ProgramWait {
  /** Ends the program with everything it started. */
  signal?: AbortSignal;
  /** It is ended when it neither writes nor uses the processor for this long. */
  quietMinutes: number;
  onOutput: (text: string, from: 'stdout' | 'stderr') => void;
  /** Called once it runs, so that a later FLUJO can end it when this one is gone. */
  onStarted?: (program: StartedProgram) => void;
}

/**
 * Gives the exit code of a program that may take as long as it needs, as long as it works. On Mac and Linux it must
 * lead a process group.
 */
export async function untilProgramEnds(child: ChildProcess, name: string, { signal, quietMinutes, onOutput, onStarted }: ProgramWait): Promise<number | null> {
  const life = createProgressSignal();
  for (const from of ['stdout', 'stderr'] as const) {
    child[from]!.setEncoding('utf8');
    child[from]!.on('data', (text: string) => { life.advance(); onOutput(text, from); });
  }
  const ended = new Promise<number | null>((resolve, reject) => {
    child.once('error', reject);
    child.once('close', resolve);
  });
  let stop = () => {};
  const stopped = new Promise<never>((_resolve, reject) => {
    stop = () => { void killProcessTreeAndWait(child).then(() => reject(signal!.reason)); };
  });
  signal?.addEventListener('abort', stop, { once: true });
  if (signal?.aborted) stop();

  let used = '';
  const lookForLife = child.pid === undefined ? undefined : programAtWork(child.pid);
  const look = async () => {
    const now = await lookForLife!();
    if (now.used !== used) life.advance();
    used = now.used;
    return now.program;
  };
  const isUnknown = (error: unknown) => log.debug('It is not known what a program is doing', { name, error });
  let isRunning = true;
  if (lookForLife && onStarted) void look().then(program => { if (program && isRunning) onStarted(program); }).catch(isUnknown);
  const looking = lookForLife && setInterval(() => { look().catch(isUnknown); }, LOOK_FOR_LIFE_EVERY_MS);
  try {
    const outcome = await waitWhileProgressing(Promise.race([ended, stopped]), { allowedQuietMs: quietMinutes * 60_000, progress: life });
    signal?.throwIfAborted();
    if (outcome.settled) return outcome.value;
    await killProcessTreeAndWait(child);
    throw new Error(`${name}: nothing happened for ${quietMinutes} minutes.`);
  } finally {
    isRunning = false;
    clearInterval(looking);
    signal?.removeEventListener('abort', stop);
  }
}
