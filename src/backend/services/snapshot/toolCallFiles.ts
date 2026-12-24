import { promises as fs } from 'node:fs';
import path from 'node:path';
import { linkedWork, type LinkedWork } from '@/backend/services/fleet/fleetCaller';
import { noteFileChanges } from '@/backend/services/fleet/machineChanges';
import { isRecord } from '@/shared/utils/records';
import { createLogger } from '@/utils/logger';
import { shadowRepoService } from './ShadowRepoService';
import { snapshotStore } from './SnapshotStore';

/**
 * Which project files the work of a linked machine changes (#1926). FLUJO makes every app call itself, also for an AI
 * that works alone, so it looks at a folder when a call that can change files begins, and again when it ends. Between
 * two calls it compares nothing, so what the person does there stays theirs; only while a command the work started goes
 * on, everything up to the next look counts as its work.
 */

const log = createLogger('backend/services/snapshot/toolCallFiles');

/** The folders one piece of work changes files in right now. */
export interface FileWatch {
  /** App calls that have not ended. */
  running: number;
  /** Apps in which a command this work started goes on. */
  goingOn: Set<string>;
  /** Each folder's state at the last look. */
  looks: Map<string, string>;
  /** One look after the other, because each compares with the one before. */
  turn: Promise<void>;
  /** Whether this work already had the store cleaned up; measuring its size takes longer than a look. */
  tidied: boolean;
}

/** The allowed folders of an app that keeps saved states of them; none for every other app. */
export async function foldersWithSavedStates(serverName: string, callerNodeId?: string): Promise<string[]> {
  const [{ loadEffectiveRoots }, { loadServerConfigs }] = await Promise.all([
    import('@/backend/services/mcp/internal/confinement'),
    import('@/backend/services/mcp/config'),
  ]);
  const loaded = await loadServerConfigs();
  const access = Array.isArray(loaded) ? loaded.find(config => config.name === serverName)?.hostPathAccess : undefined;
  return access?.snapshots === true ? loadEffectiveRoots(serverName, access.environmentRootVariables, callerNodeId) : [];
}

const isFolder = (folder: string) => fs.stat(folder).then(stat => stat.isDirectory(), () => false);
const isProject = (folder: string) => fs.access(path.join(folder, '.git')).then(() => true, () => false);

/** An allowed folder often holds many projects: finds the ones a call names in its arguments. */
async function namedProjects(folders: readonly string[], args: Record<string, unknown>): Promise<string[]> {
  const { isInside } = await import('@/backend/services/mcp/internal/confinement');
  const projects: string[] = [];
  for (const folder of folders) {
    for (const value of Object.values(args).filter(value => typeof value === 'string')) {
      const target = path.resolve(folder, value);
      if (!isInside(folder, target)) continue;
      let current = folder;
      for (const part of path.relative(folder, target).split(path.sep)) {
        current = path.join(current, part);
        if (!await isFolder(current)) break;
        if (await isProject(current)) projects.push(current);
      }
    }
  }
  return projects;
}

/** Everything a look does shares one hold of the store. */
function inTurn(watch: FileWatch, look: () => Promise<void>): Promise<void> {
  return watch.turn = watch.turn.then(() => snapshotStore.withAccess('capture', look))
    .catch(error => log.warn('Could not look at what a linked machine changes', error));
}

async function firstLook(work: LinkedWork, watch: FileWatch, folders: readonly string[]): Promise<void> {
  for (const folder of folders.filter(folder => !watch.looks.has(folder))) {
    try {
      const state = await shadowRepoService.look(folder, work);
      if (state) watch.looks.set(folder, state);
    } catch (error) {
      log.warn(`Changes of a linked machine in ${folder} cannot be noted`, error);
    }
  }
}

async function lookAgain(work: LinkedWork, watch: FileWatch): Promise<void> {
  let changes = false;
  for (const [folder, before] of [...watch.looks]) {
    const goesOn = watch.running > 0 || watch.goingOn.size > 0;
    try {
      const { changed, state } = await shadowRepoService.compare(folder, before, goesOn ? work : undefined);
      await noteFileChanges(folder, changed);
      changes ||= changed.length > 0;
      if (goesOn && !state) continue;
      if (state) watch.looks.set(folder, state);
      else watch.looks.delete(folder);
      await shadowRepoService.forgetLook(folder, before);
    } catch (error) {
      log.warn(`Changes of a linked machine in ${folder} could not be noted`, error);
      watch.looks.delete(folder);
    }
  }
  if (changes && !watch.tidied) {
    watch.tidied = true;
    await snapshotStore.cleanupWhenNeeded();
  }
}

/** Looks at `folders` now; the function it returns looks again and notes what changed. Neither ever throws. */
async function watchFolders(work: LinkedWork, folders: readonly string[]): Promise<() => Promise<void>> {
  const watch = work.watch ??= { running: 0, goingOn: new Set(), looks: new Map(), turn: Promise.resolve(), tidied: false };
  watch.running += 1;
  await inTurn(watch, () => firstLook(work, watch, folders));
  return () => {
    watch.running -= 1;
    return inTurn(watch, () => lookAgain(work, watch));
  };
}

/** One app call. `changesNothing` is asked only when the call could count. */
interface ToolCall {
  serverName: string;
  callerNodeId?: string;
  chatFolder?: string;
  args: Record<string, unknown>;
  changesNothing: () => Promise<boolean>;
}

export interface WatchedToolCall {
  /** Reads from the app's answer whether something it started goes on (`_meta.flujo.running`). */
  answered: (answer: unknown) => void;
  end: () => Promise<void>;
}

/** Watches the project folders an app call can change files in. Undefined when it cannot, or is not a linked machine's. */
export async function watchToolCallFiles(call: ToolCall): Promise<WatchedToolCall | undefined> {
  const work = linkedWork();
  if (!work) return undefined;
  let folders: string[];
  try {
    const allowed = await foldersWithSavedStates(call.serverName, call.callerNodeId);
    if (allowed.length === 0 || await call.changesNothing()) return undefined;
    const reachable = call.chatFolder ? [...allowed, call.chatFolder] : allowed;
    folders = [...new Set([...reachable, ...await namedProjects(reachable, call.args)])];
  } catch (error) {
    log.warn(`Could not find the project folders of a call of ${call.serverName}`, error);
    return undefined;
  }
  const end = await watchFolders(work, folders);
  return {
    answered: (answer) => {
      const meta = isRecord(answer) && isRecord(answer._meta) ? answer._meta.flujo : undefined;
      if (isRecord(meta) && meta.running === true) work.watch?.goingOn.add(call.serverName);
      else work.watch?.goingOn.delete(call.serverName);
    },
    end,
  };
}
