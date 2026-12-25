// Asks before FLUJO is closed while something is not saved yet. Knows nothing about Electron, so it is tested alone.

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
