// Asks before FLUJO is closed while something is not saved yet. Knows nothing about Electron, so it is tested alone.
import { randomUUID } from 'node:crypto';
import { connect, createServer } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

// Longer than the 30 seconds after which src/server.mjs ends a FLUJO that does not stop.
const QUIT_WAIT_MS = 45_000;
const SAVES = 's';
const CLOSES = 'c';

/** What the person can choose, in the order of the buttons. */
export const CHOICES = Object.freeze(/** @type {const} */ (['wait', 'tryAgain', 'closeAnyway']));

/**
 * Settles with true once FLUJO may close: everything is saved, or the person closes it all the same. With "Wait" it settles
 * with false, and `later` is called as soon as everything is saved.
 *
 * @param {import('./server.mjs').FlujoServer} server
 * @param {{ ask: (notSaved: string[], allSaved: AbortSignal) => Promise<typeof CHOICES[number]>, later: () => void }} options
 * `allSaved` closes the question when it is no longer one.
 */
export async function mayClose(server, { ask, later }) {
  while (server.notSaved) {
    const allSaved = new AbortController();
    const look = () => { if (!server.notSaved) allSaved.abort(); };
    server.on('saving', look);
    try {
      const choice = await ask(server.notSaved, allSaved.signal);
      if (choice === 'closeAnyway' || !server.notSaved) return true;
      if (choice === 'wait') {
        const goOn = () => {
          if (server.notSaved) return;
          server.off('saving', goOn);
          later();
        };
        server.on('saving', goOn);
        return false;
      }
      await server.saveNow();
    } finally {
      server.off('saving', look);
    }
  }
  return true;
}

/**
 * Asks the running app to quit and settles with true once it is gone. It may take any time while that app says that
 * something is not saved yet, and `waitMs` when it says nothing. The two talk without a file, because the disk may be full.
 *
 * @param {(address: string) => boolean} isGone also hands the running app the address at which this one listens
 */
export async function waitUntilGone(isGone, { waitMs = QUIT_WAIT_MS, lookEveryMs = 500 } = {}) {
  const name = `flujo-quit-${randomUUID()}`;
  const address = process.platform === 'win32' ? `\\\\.\\pipe\\${name}` : path.join(os.tmpdir(), name);
  /** @type {import('node:net').Socket | undefined} */
  let running;
  let saves = false;
  let until = Date.now() + waitMs;
  const hear = (word) => { saves = word === SAVES; until = Date.now() + waitMs; };
  const listener = createServer((app) => {
    running = app;
    app.setEncoding('utf8');
    app.on('data', (/** @type {string} */ words) => hear(words.at(-1)));
    app.on('error', () => {});
    app.on('close', () => hear(CLOSES));
  });
  await new Promise((resolve) => {
    listener.on('error', resolve);
    listener.listen(address, () => resolve(undefined));
  });
  try {
    while (!isGone(address)) {
      if (!saves && Date.now() >= until) return false;
      await delay(lookEveryMs);
    }
    return true;
  } finally {
    listener.close();
    running?.destroy();
  }
}

/** Tells the one that asked this app to quit whether something is not saved yet, until this app is gone. */
export function tellWhoAsked(server, address) {
  const asker = connect(address);
  const tell = () => { asker.write(server.notSaved ? SAVES : CLOSES); };
  server.on('saving', tell);
  asker.on('error', () => {});
  asker.on('close', () => { server.off('saving', tell); });
  tell();
}
