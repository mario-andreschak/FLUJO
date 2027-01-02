import { url as debuggerAddress } from 'node:inspector';
import { notSavedTexts as texts } from '@/shared/notSavedTexts';
import type { WaitingSave } from '@/shared/types/waitingSave';
import { allWaitingSaves, onSaveTried, tryWaitingSavesNow } from '@/utils/durableSave';

declare global {
  var __flujo_alive_timer: NodeJS.Timeout | undefined;
}

const ALIVE_MS = 10_000;

const different = <T>(values: T[]) => [...new Set(values)];

/** What is not saved yet and why, one text for each language, in the order of the catalogs. */
function notSavedInAllLanguages(saves: WaitingSave[]): string[] {
  return texts['storage.waiting'].map((waiting, language) => different(saves.map(({ problem }) => problem)).map(problem => {
    const kinds = different(saves.filter(save => save.problem === problem).map(({ kind }) => kind));
    const things = kinds.map(kind => texts[`storage.kind.${kind}`][language]).join(', ');
    return `${texts[`storage.notSaved.${problem}`][language]} ${waiting.replace('{things}', things)}`;
  }).join(' '));
}

export const hasLauncher = (): boolean => process.env.FLUJO_LAUNCHER === String(process.ppid) && Boolean(process.send);

const ANSWER_MS = 5_000;

/**
 * Asks the desktop app whether it starts together with this computer, or has it do so from now on. `null` when there is no
 * desktop app around this FLUJO, or none that can.
 */
export async function startWithComputer(wanted?: boolean): Promise<boolean | null> {
  if (process.env.FLUJO_DESKTOP !== '1' || !hasLauncher()) return null;
  return new Promise(resolve => {
    const done = (starts: boolean | null) => {
      clearTimeout(patience);
      process.off('message', hear);
      resolve(starts);
    };
    const hear = (message: { type?: unknown; starts?: boolean | null } | null) => {
      if (message?.type === 'flujo:startsWithComputer') done(message.starts ?? null);
    };
    const patience = setTimeout(done, ANSWER_MS, null);
    process.on('message', hear);
    process.send?.({ type: 'flujo:startWithComputer', wanted }, undefined, undefined, () => undefined);
  });
}

/**
 * From now on the launcher hears that this FLUJO still gets to its work, and starts it again when it stands still
 * (bin/server-watch.mjs). A debugger may halt it for as long as it likes.
 */
export function sayAlive(): void {
  const say = () => process.send?.({ type: 'flujo:alive', mayStandStill: debuggerAddress() !== undefined }, undefined, undefined, () => undefined);
  if (globalThis.__flujo_alive_timer || !hasLauncher()) return;
  globalThis.__flujo_alive_timer = setInterval(say, ALIVE_MS).unref();
  say();
}

/**
 * Keeps the launcher informed about what is not saved yet, so that it can ask before FLUJO is closed (bin/server-stop.mjs), and
 * does what it says.
 */
export function talkToLauncher({ stop }: { stop: (reason: string) => void }): void {
  let told = false;
  const tell = () => {
    const saves = allWaitingSaves();
    if (!saves.length && !told) return;
    told = saves.length > 0;
    process.send?.({ type: 'flujo:notSaved', texts: told ? notSavedInAllLanguages(saves) : undefined }, undefined, undefined, () => undefined);
  };
  onSaveTried(tell);
  tell();
  // Windows ends a process at once when it is sent SIGTERM, so there the launcher asks this way.
  process.on('message', (message: { type?: unknown } | null) => {
    if (message?.type === 'flujo:stop') stop('a stop request');
    if (message?.type === 'flujo:saveNow') void tryWaitingSavesNow();
  });
  // A channel that closes means the launcher is gone.
  process.once('disconnect', () => stop('the end of its launcher'));
}
