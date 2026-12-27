import { spawn } from 'node:child_process';
import process from 'node:process';
import { setTimeout as delay } from 'node:timers/promises';

const ASK_AGAIN_MS = 300;

/** Opens the page in the browser of this computer, where it has one. @param {string} url */
export function openPage(url) {
  const [command, ...args] = process.platform === 'win32' ? ['cmd', '/c', 'start', '""', url]
    : [process.platform === 'darwin' ? 'open' : 'xdg-open', url];
  const opener = spawn(command, args, { stdio: 'ignore', detached: true });
  opener.on('error', () => { /* A computer without a browser. */ });
  opener.unref();
}

/**
 * Opens the page once FLUJO answers there, however long its start takes.
 * @param {string} url
 * @returns {() => void} gives it up
 */
export function openPageWhenReady(url) {
  let isWanted = true;
  const answers = () => fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(10_000) }).then((response) => response.body?.cancel(), () => false);
  void (async () => {
    while (isWanted && await answers() === false) await delay(ASK_AGAIN_MS, undefined, { ref: false });
    if (isWanted) openPage(url);
  })();
  return () => { isWanted = false; };
}
