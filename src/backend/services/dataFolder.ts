import { promises as fs } from 'node:fs';
import path from 'node:path';
import { after } from 'next/server';
import { readLastStart, writeLastStart } from '../../../bin/start-values.mjs';
import { DATA_PARTS, dropWhatCame, holdsData, isOnItsWay, takeAlong } from '../../../bin/take-along.mjs';
import { canOpenFolder } from '@/backend/services/earlierFiles/openFolder';
import { problemWith } from '@/shared/runtimeEnvironment';
import type { DataFolderNews, HowFolder, LookedInto, WhyNotThere } from '@/shared/types/dataFolder';
import { createLogger } from '@/utils/logger';
import { getDataDir } from '@/utils/paths';
import { canonicalRealpath } from '@/utils/realpath';
import { isDiskFull } from '@/utils/transientFileRetry';
import { tellChangeEverywhere } from '@/utils/workspaceChanges';
import { startAnew } from './newVersions';
import { readRuntimeEnvironmentFile, saveRuntimeValue } from './runtimeEnvironment';
import { folderIsKnown, startNews, theStart } from './theStart';

const log = createLogger('backend/services/dataFolder');
const FOLDER = 'FLUJO_DATA_DIR';
/** The folder the data gets beside other things. */
const OWN_FOLDER = 'FLUJO';

interface Runtime {
  moving?: DataFolderNews['moving'] & { stop: AbortController };
  problem?: DataFolderNews['problem'];
}
const runtime = ((globalThis as { __flujoDataFolder?: Runtime }).__flujoDataFolder ??= {});

const directory = () => process.env.FLUJO_RUNTIME_ENV_DIR!;
const isGivenOutside = () => theStart().given.includes(FOLDER);

function show(change: Runtime): void {
  Object.assign(runtime, change);
  tellChangeEverywhere('versions');
}

const isInside = (folder: string, other: string) => {
  const way = path.relative(other, folder);
  return way === '' || (!way.startsWith('..') && !path.isAbsolute(way));
};

/** Where a folder really lies, also one that is not made yet, and the nearest one that is there. */
async function realPlace(folder: string): Promise<{ place: string; nearest: string } | undefined> {
  const real = await canonicalRealpath(folder).catch(() => undefined);
  if (real) return { place: real, nearest: real };
  const above = path.dirname(folder);
  const found = above === folder ? undefined : await realPlace(above);
  return found && { ...found, place: path.join(found.place, path.basename(folder)) };
}

const whyNot = (error: unknown): WhyNotThere => {
  if (isDiskFull(error)) return 'full';
  return ['EACCES', 'EPERM', 'EROFS'].includes((error as NodeJS.ErrnoException).code ?? '') ? 'noRights' : 'failed';
};

export async function dataFolder(): Promise<DataFolderNews> {
  const folder = getDataDir();
  const isGiven = isGivenOutside();
  const { place, folder: before } = isGiven ? {} : await readLastStart(directory());
  const { moving, problem } = runtime;
  const { configured } = await readRuntimeEnvironmentFile();
  return {
    folder,
    isGiven,
    isWaiting: startNews(configured).waiting.includes(FOLDER),
    ...(before && place === folder && { before: { folder: before.before, how: before.how, isSaid: before.isSaid === true } }),
    ...(moving && { moving: { to: moving.to, share: moving.share } }),
    ...(problem && { problem }),
    canOpen: canOpenFolder(),
  };
}

/** Looks into a folder somebody would like to have the data in, and changes nothing. */
export async function lookInto(wanted: string, seen: string[] = []): Promise<LookedInto> {
  const folder = wanted.trim();
  if (!folder || problemWith(FOLDER, folder, process.platform === 'win32')) return { problem: 'invalid' };
  const found = await realPlace(path.resolve(folder));
  if (!found) return { problem: 'gone' };
  const { place, nearest } = found;
  if (seen.includes(place)) return { problem: 'failed' };
  const now = await canonicalRealpath(getDataDir());
  if (path.relative(place, now) === '') return { problem: 'same' };
  if (DATA_PARTS.some((part) => isInside(place, path.join(now, part)))) return { problem: 'inside' };
  if (await holdsData(place)) return { place, holdsData: true };
  try {
    const names = await fs.readdir(place).catch((error: NodeJS.ErrnoException) => { if (error.code === 'ENOENT') return []; throw error; });
    await fs.access(nearest, fs.constants.W_OK);
    return names.length > 0 && !await isOnItsWay(place) ? await lookInto(path.join(place, OWN_FOLDER), [...seen, place]) : { place, holdsData: false };
  } catch (error) {
    return { problem: (error as NodeJS.ErrnoException).code === 'ENOTDIR' ? 'invalid' : whyNot(error) };
  }
}

type Once = Parameters<typeof startAnew>[0];

/** From the next start on the data lies there. FLUJO makes that start itself where it can. */
async function startWith(place: string, once: Once, take?: { from: string; to: string }): Promise<void> {
  const choose = async () => {
    await writeLastStart(directory(), { ...await readLastStart(directory()), take });
    await saveRuntimeValue(FOLDER, place === theStart().usualFolder ? '' : place);
    tellChangeEverywhere('versions');
  };
  if (!await startAnew(once, choose)) await choose();
}

/** Copies the data while FLUJO goes on; the next start brings what changed meanwhile and uses the new folder. */
async function takeThere(place: string, stop: AbortController): Promise<void> {
  const from = getDataDir();
  try {
    await takeAlong({ from, to: place }, {
      signal: stop.signal,
      onProgress(done, all) {
        const share = Math.floor((done / Math.max(all, 1)) * 100);
        if (share !== runtime.moving?.share) show({ moving: { to: place, share, stop } });
      },
    });
    stop.signal.throwIfAborted();
    await startWith(place, (start) => start(), { from, to: place });
    show({ moving: undefined });
  } catch (error) {
    await dropWhatCame(place).catch((failure) => log.warn('What had come along could not be removed', failure));
    if (!stop.signal.aborted) log.warn('The data did not come along', error);
    show({ moving: undefined, ...(!stop.signal.aborted && { problem: { to: place, why: whyNot(error), detail: (error as Error).message } }) });
  }
}

/** Answers why the data cannot lie in that folder. */
export async function moveTo(folder: string, how: HowFolder): Promise<WhyNotThere | undefined> {
  const found = await lookInto(folder);
  if ('problem' in found) return found.problem;
  if (runtime.moving || isGivenOutside() || found.holdsData !== (how === 'there')) return 'failed';
  if (how === 'there') await startWith(found.place, after);
  else {
    const stop = new AbortController();
    if (how === 'taken') show({ moving: { to: found.place, share: 0, stop }, problem: undefined });
    let place: string;
    try {
      await fs.mkdir(found.place, { recursive: true });
      place = await canonicalRealpath(found.place);
    } catch (error) {
      if (how === 'taken') show({ moving: undefined });
      return whyNot(error);
    }
    if (how === 'taken') void takeThere(place, stop);
    else {
      await dropWhatCame(found.place);
      await startWith(found.place, after);
    }
  }
  return undefined;
}

export function stopMoving(): void {
  runtime.moving?.stop.abort();
}

/** The person has read what happened to the folder. */
export async function sayItIsKnown(): Promise<void> {
  const lastStart = await readLastStart(directory());
  if (lastStart.folder) await writeLastStart(directory(), { ...lastStart, folder: { ...lastStart.folder, isSaid: true } });
  folderIsKnown();
  show({ problem: undefined });
}
