import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { launchFailureReason } from './managedChromium.js';

// A download of about 150 MB on a slow line, with room to spare. A stuck download must not keep the browser
// tool waiting forever: after this the next browser call starts a fresh one.
const INSTALL_TIMEOUT_MS = 15 * 60_000;
const KEPT_OUTPUT_CHARS = 4_000;

/** Patchright's own lock: FLUJO, or another program, puts the browser there right now, and half of it cannot start. */
export function isChromiumBeingInstalled(): boolean {
  const folder = process.env.PLAYWRIGHT_BROWSERS_PATH?.trim();
  return Boolean(folder) && existsSync(path.join(folder!, '__dirlock'));
}

/** Downloads the managed Chromium with Patchright's own installer, the same step scripts/install-browser.mjs runs. */
export function installChromium(): Promise<void> {
  const packageJson = createRequire(import.meta.url).resolve('patchright/package.json');
  const cli = path.join(path.dirname(packageJson), 'cli.js');
  const env = { ...process.env };
  delete env.NODE_TLS_REJECT_UNAUTHORIZED;

  return new Promise((resolve, reject) => {
    let output = '';
    let settled = false;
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

    const finish = (failure?: string) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (failure) reject(new Error(`Downloading Chromium failed: ${failure}`));
      else resolve();
    };
    const timer = setTimeout(() => {
      child.kill();
      finish(`it took longer than ${INSTALL_TIMEOUT_MS / 60_000} minutes`);
    }, INSTALL_TIMEOUT_MS);

    child.once('error', (error) => finish(launchFailureReason(error)));
    child.once('close', (code, signal) => {
      if (code === 0) finish();
      else finish(`${signal ?? `exit ${code}`}: ${launchFailureReason(output.trim().split(/\r?\n/).pop())}`);
    });
  });
}
