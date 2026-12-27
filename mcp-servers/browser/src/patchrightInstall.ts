import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { installFailure } from './managedChromium.js';

const KEPT_OUTPUT_CHARS = 4_000;

/** Patchright's own lock: FLUJO, or another program, puts the browser there right now, and half of it cannot start. */
export function isChromiumBeingInstalled(): boolean {
  const folder = process.env.PLAYWRIGHT_BROWSERS_PATH?.trim();
  return Boolean(folder) && existsSync(path.join(folder!, '__dirlock'));
}

/**
 * Downloads the managed Chromium with Patchright's own installer, the same step scripts/install-browser.mjs runs.
 * It takes as long as the line needs. The installer itself ends a connection on which nothing arrives any more.
 */
export function installChromium(): Promise<void> {
  const packageJson = createRequire(import.meta.url).resolve('patchright/package.json');
  const cli = path.join(path.dirname(packageJson), 'cli.js');
  const env = { ...process.env };
  delete env.NODE_TLS_REJECT_UNAUTHORIZED;

  return new Promise((resolve, reject) => {
    let output = '';
    const child = spawn(process.execPath, [cli, 'install', 'chromium', '--no-progress'], {
      cwd: path.dirname(packageJson),
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    const keep = (chunk: Buffer) => {
      output = `${output}${chunk.toString('utf8')}`.slice(-KEPT_OUTPUT_CHARS);
    };
    child.stdout?.on('data', keep);
    child.stderr?.on('data', keep);

    child.once('error', (error) => reject(installFailure('no start', error.message)));
    child.once('close', (code, signal) => {
      if (code === 0) resolve();
      else reject(installFailure(signal ?? `exit ${code}`, output));
    });
  });
}
