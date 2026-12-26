import { spawn } from 'node:child_process';
import { killProcessTree, killProcessTreeAndWait } from './killProcessTree';

export interface CommandOutcome {
  code: number | null;
  output: string;
  timedOut: boolean;
}

/**
 * Runs a shell command, or a program with its arguments, in its own process and gives everything it printed. It waits as
 * long as that takes, also when it prints nothing (`npm ci` is silent until it is done), and ends it only after
 * `timeoutMs` or through `signal`, when given. After `signal` nothing the command started runs any more.
 */
export function runToEnd(command: string | [program: string, ...args: string[]], options: {
  cwd: string; env?: NodeJS.ProcessEnv; timeoutMs?: number; signal?: AbortSignal;
}): Promise<CommandOutcome> {
  return new Promise((resolve, reject) => {
    const [program, args] = typeof command === 'string' ? [command, []] : [command[0], command.slice(1)];
    const child = spawn(program, args, {
      cwd: options.cwd,
      shell: typeof command === 'string',
      env: options.env ?? process.env,
      detached: process.platform !== 'win32',
      windowsHide: true,
    });
    let output = '';
    const collect = (data: Buffer) => { output += data.toString(); };
    child.stdout?.on('data', collect);
    child.stderr?.on('data', collect);
    let ending: Promise<unknown> | undefined;
    const stop = () => { ending = killProcessTreeAndWait(child); };
    if (options.signal?.aborted) stop();
    options.signal?.addEventListener('abort', stop, { once: true });
    const timer = options.timeoutMs === undefined ? undefined : setTimeout(() => {
      child.once('close', killProcessTree(child));
      resolve({ code: null, output, timedOut: true });
    }, options.timeoutMs);
    const finish = () => { clearTimeout(timer); options.signal?.removeEventListener('abort', stop); };
    child.once('error', error => { finish(); reject(error); });
    child.once('close', async code => { finish(); await ending; resolve({ code, output, timedOut: false }); });
  });
}
