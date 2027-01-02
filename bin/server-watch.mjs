/** As often as the server says that it is alive (`sayAlive` in src/backend/launcher.ts). */
const LOOK_MS = 10_000;
const SILENT_LOOKS = 18;

/**
 * Calls `onStoodStill` when a server that has said it is alive says nothing for three minutes. Its only thread is stuck then, so
 * it could not say so itself. What counts are the looks that heard nothing: a computer that slept, or gave this process no time
 * either, makes fewer of them, not longer ones. A server is not watched before its first sign, nor while a debugger may halt it.
 * @param {import('node:events').EventEmitter} child
 * @param {() => void} onStoodStill
 * @returns {() => void} ends the watch
 */
export function watchServer(child, onStoodStill, { lookMs = LOOK_MS, silentLooks = SILENT_LOOKS } = {}) {
  /** @type {NodeJS.Timeout | undefined} */
  let looking;
  const end = () => {
    clearInterval(looking);
    child.off('message', hear);
  };
  function hear(/** @type {{ type?: unknown, mayStandStill?: boolean } | null} */ message) {
    if (message?.type !== 'flujo:alive') return;
    clearInterval(looking);
    if (message.mayStandStill) return;
    let looks = 0;
    looking = setInterval(() => {
      looks += 1;
      if (looks < silentLooks) return;
      end();
      onStoodStill();
    }, lookMs);
  }
  child.on('message', hear);
  return end;
}
