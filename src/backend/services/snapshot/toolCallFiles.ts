import { promises as fs } from 'node:fs';
import path from 'node:path';
import { linkedMachineAtWork } from '@/backend/services/fleet/fleetCaller';
import { noteFileChanges } from '@/backend/services/fleet/machineChanges';
import { createLogger } from '@/utils/logger';
import { shadowRepoService } from './ShadowRepoService';

const log = createLogger('backend/services/snapshot/toolCallFiles');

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

/** One app call. `changesNothing` is asked only when the call could count. */
interface ToolCall {
  serverName: string;
  callerNodeId?: string;
  chatFolder?: string;
  args: Record<string, unknown>;
  changesNothing: () => Promise<boolean>;
}

async function savedStatesBefore(call: ToolCall): Promise<Map<string, string>> {
  const states = new Map<string, string>();
  try {
    const allowed = await foldersWithSavedStates(call.serverName, call.callerNodeId);
    if (allowed.length === 0 || await call.changesNothing()) return states;
    const folders = call.chatFolder ? [...allowed, call.chatFolder] : allowed;
    for (const folder of new Set([...folders, ...await namedProjects(folders, call.args)])) {
      const state = await shadowRepoService.capture(folder);
      if (state) states.set(folder, state);
    }
  } catch (error) {
    log.warn(`Could not save how the project folders were before a call of ${call.serverName}`, error);
  }
  return states;
}

/** Runs an app call; in the work of a linked machine, notes the project files it changed (#1926). */
export async function notingFileChanges<T>(call: ToolCall, run: () => Promise<T>): Promise<T> {
  if (!linkedMachineAtWork()) return run();
  const before = await savedStatesBefore(call);
  try {
    return await run();
  } finally {
    for (const [folder, state] of before) {
      const after = await shadowRepoService.capture(folder);
      if (after) await noteFileChanges(folder, state, (await shadowRepoService.files(folder, state, after)).map(file => file.path));
    }
  }
}
