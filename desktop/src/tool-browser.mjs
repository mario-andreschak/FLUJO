// The browser FLUJO's browser tool drives (Chromium, about 150 MB). It belongs to this computer, not to the installer,
// so it is fetched in the background after a start, while FLUJO is already usable. When it is there, nothing is fetched.
import { spawn } from 'node:child_process';
import { closeSync, mkdirSync, openSync } from 'node:fs';
import path from 'node:path';
import { endTree } from './server.mjs';

/** @returns {{ done: Promise<boolean>, stop: () => void }} done: whether the browser is there now */
export function fetchToolBrowser({ node, flujoPackage, environment, logFile }) {
  mkdirSync(path.dirname(logFile), { recursive: true });
  const log = openSync(logFile, 'w');
  const script = path.join(flujoPackage, 'mcp-servers', 'browser', 'scripts', 'install-browser.mjs');
  const child = spawn(node, [script], { stdio: ['ignore', log, log], env: environment, windowsHide: true, detached: process.platform !== 'win32' });
  closeSync(log);
  const done = new Promise((resolve) => {
    child.once('error', () => resolve(false));
    child.once('exit', (code) => resolve(code === 0));
  });
  return { done, stop: () => { if (child.pid && child.exitCode === null && child.signalCode === null) endTree(child, { group: true }); } };
}
