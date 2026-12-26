import { noteWhatWorked, USUAL_PORT, type Start } from '../../../bin/start-values.mjs';
import { isLiveAddressName, RUNTIME_ENVIRONMENT_DEFINITIONS, type StartNews } from '@/shared/runtimeEnvironment';
import { getDataDir } from '@/utils/paths';

const runtime = ((globalThis as { __flujoStart?: { start?: Start; chosen?: Record<string, string> } }).__flujoStart ??= {});

/** What the launcher says about this start. Without a launcher everything was set where FLUJO is started. */
export function theStart(): Start {
  return runtime.start ??= process.env.FLUJO_START
    ? JSON.parse(process.env.FLUJO_START) as Start
    : { port: process.env.FLUJO_PORT ?? USUAL_PORT, given: ['FLUJO_PORT', 'FLUJO_DATA_DIR'], leftOut: [], usualFolder: getDataDir() };
}

/** FLUJO works, so what was chosen for this start works. Later starts come back to it. */
export async function noteThisStart(): Promise<void> {
  const directory = process.env.FLUJO_RUNTIME_ENV_DIR;
  if (process.env.FLUJO_START && directory) runtime.chosen = await noteWhatWorked(directory, theStart().leftOut);
}

export function startNews(configured: Readonly<Record<string, string>>): StartNews {
  const { port, given, leftOut, usualFolder } = theStart();
  const folder = getDataDir();
  const now = (name: string) => ({ FLUJO_PORT: port, FLUJO_DATA_DIR: folder }[name] ?? process.env[name] ?? '');
  const wanted = (name: string) => configured[name]?.trim() || ({ FLUJO_PORT: USUAL_PORT, FLUJO_DATA_DIR: usualFolder }[name] ?? '');
  const isLeftOut = (name: string) => leftOut.some((left) => left.name === name);
  const waits = (name: string) => {
    if (given.includes(name) || isLiveAddressName(name)) return false;
    if (!isLeftOut(name) && (configured[name]?.trim() ?? '') === (runtime.chosen?.[name]?.trim() ?? '')) return false;
    return !leftOut.some((left) => left.name === name && left.value === configured[name]?.trim()) && wanted(name) !== now(name);
  };
  return {
    port, folder, given, usualFolder,
    leftOut: leftOut.filter(({ name, value }) => configured[name]?.trim() === value),
    waiting: RUNTIME_ENVIRONMENT_DEFINITIONS.map(({ name }) => name).filter(waits),
  };
}
