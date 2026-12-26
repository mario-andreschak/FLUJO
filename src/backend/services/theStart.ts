import { noteWhatWorked, USUAL_PORT, type Start } from '../../../bin/start-values.mjs';
import { isLiveAddressName, RUNTIME_ENVIRONMENT_DEFINITIONS, type StartNews } from '@/shared/runtimeEnvironment';
import type { Moves } from '@/shared/types/changes';
import { getDataDir } from '@/utils/paths';
import { tellChangeEverywhere } from '@/utils/workspaceChanges';

interface Runtime { start?: Start; chosen?: Record<string, string>; isOtherFolder?: boolean; moves?: Moves }
const runtime = ((globalThis as { __flujoStart?: Runtime }).__flujoStart ??= {});

/** What the launcher says about this start. Without a launcher everything was set where FLUJO is started. */
export function theStart(): Start {
  return runtime.start ??= process.env.FLUJO_START
    ? JSON.parse(process.env.FLUJO_START) as Start
    : { port: process.env.FLUJO_PORT ?? USUAL_PORT, given: ['FLUJO_PORT', 'FLUJO_DATA_DIR'], leftOut: [], usualFolder: getDataDir(), how: 'there' };
}

/** The person has to hear something about this start, on every page. A page can be opened before it is known. */
export const hasStartNews = (): boolean => theStart().leftOut.length > 0 || runtime.isOtherFolder !== false;

/** FLUJO works, so what was chosen for this start works. Later starts come back to it. */
export async function noteThisStart(): Promise<void> {
  const directory = process.env.FLUJO_RUNTIME_ENV_DIR;
  if (!process.env.FLUJO_START || !directory) {
    runtime.isOtherFolder = false;
    return;
  }
  const { leftOut, given, how } = theStart();
  const { chosen, folder } = await noteWhatWorked(directory, leftOut, given.includes('FLUJO_DATA_DIR') ? undefined : { place: getDataDir(), how });
  runtime.chosen = chosen;
  runtime.isOtherFolder = Boolean(folder && !folder.isSaid);
  tellChangeEverywhere('versions');
}

/** Says to every page at which port FLUJO starts again, while it still can. */
export function tellNewAddress(configured: Readonly<Record<string, string>>): void {
  if (!startNews(configured).waiting.includes('FLUJO_PORT')) return;
  runtime.moves = { from: theStart().port, to: configured.FLUJO_PORT?.trim() || USUAL_PORT };
  tellChangeEverywhere('address');
}
export const whereItMoves = () => runtime.moves;

export function folderIsKnown(): void {
  runtime.isOtherFolder = false;
}

export function startNews(configured: Readonly<Record<string, string>>): StartNews {
  const { port, given, leftOut, usualFolder } = theStart();
  const folder = getDataDir();
  const now = (name: string) => ({ FLUJO_PORT: port, FLUJO_DATA_DIR: folder }[name] ?? process.env[name] ?? '');
  const wanted = (name: string) => configured[name]?.trim() || ({ FLUJO_PORT: USUAL_PORT, FLUJO_DATA_DIR: usualFolder }[name] ?? '');
  const isLeftOut = (name: string) => leftOut.some((left) => left.name === name);
  const isFromOwnLine = (name: string) => !configured[name] && !runtime.chosen?.[name];
  const waits = (name: string) => {
    if (given.includes(name) || isLiveAddressName(name)) return false;
    if (!isLeftOut(name) && (configured[name]?.trim() ?? '') === (runtime.chosen?.[name]?.trim() ?? '')) return false;
    return !leftOut.some((left) => left.name === name && left.value === wanted(name)) && wanted(name) !== now(name);
  };
  return {
    port, folder, given, usualFolder,
    leftOut: leftOut.filter(({ name, value }) => wanted(name) === value || isFromOwnLine(name)),
    waiting: RUNTIME_ENVIRONMENT_DEFINITIONS.map(({ name }) => name).filter(waits),
  };
}
