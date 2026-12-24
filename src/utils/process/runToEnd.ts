import { spawn } from 'node:child_process';
import { killProcessTree } from './killProcessTree';

export interface CommandOutcome {
  code: number | null;
  output: string;
  timedOut: boolean;
}

/**
 * Runs a shell command in its own process and gives everything it printed. It waits as long as the command takes, also
 * when that prints nothing (`npm ci` is silent until it is done), and ends it only after `timeoutMs`, when given.
 */
export function runToEnd(command: string, options: { cwd: string; env?: NodeJS.ProcessEnv; timeoutMs?: number }): Promise<CommandOutcome> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, {
      cwd: options.cwd,
      shell: true,
      env: options.env ?? process.env,
      detached: process.platform !== 'win32',
    });
    let output = '';
    const collect = (data: Buffer) => { output += data.toString(); };
    child.stdout?.on('data', collect);
    child.stderr?.on('data', collect);
    const timer = options.timeoutMs === undefined ? undefined : setTimeout(() => {
      child.once('close', killProcessTree(child));
      resolve({ code: null, output, timedOut: true });
    }, options.timeoutMs);
    child.once('error', error => { clearTimeout(timer); reject(error); });
    child.once('close', code => { clearTimeout(timer); resolve({ code, output, timedOut: false }); });
  });
}
