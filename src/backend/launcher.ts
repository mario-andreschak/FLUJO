import { globalMessageRows as rows } from '@/frontend/i18n/catalogs/global';
import type { WaitingSave } from '@/shared/types/waitingSave';
import { allWaitingSaves, onSaveTried, tryWaitingSavesNow } from '@/utils/durableSave';

const different = <T>(values: T[]) => [...new Set(values)];

/** What is not saved yet and why, one text for each language, in the order of the catalogs. */
function notSavedInAllLanguages(saves: WaitingSave[]): string[] {
  return rows['storage.waiting'].map((waiting, language) => different(saves.map(({ problem }) => problem)).map(problem => {
    const kinds = different(saves.filter(save => save.problem === problem).map(({ kind }) => kind));
    const things = kinds.map(kind => rows[`storage.kind.${kind}`][language]).join(', ');
    return `${rows[`storage.notSaved.${problem}`][language]} ${waiting.replace('{things}', things)}`;
  }).join(' '));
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
