import fs from 'node:fs/promises';
import path from 'node:path';
import { getWorkspaceDataDir, listKnownWorkspaceNames } from '@/utils/workspace';
import { isNotThere } from '@/utils/transientFileRetry';
import { SHARED_ITEM_KINDS } from '@/backend/services/sharedItems/kinds';
import { isWorkerMode } from '@/backend/services/workspace/workerMode';
import { hasSignInFiles } from './store';

/** How an automation names the person it runs for (`automationStarter.ts`). */
const RUNS_FOR_SOMEBODY = /"startedBy"\s*:\s*"u_[A-Za-z0-9_-]{16,64}"/;

const orNothing = <T>(nothing: T) => (error: unknown): T => {
  if (isNotThere(error)) return nothing;
  throw error;
};

/** People who sign in leave two things in a workspace: automations that run for one of them, and who changed an agent, AI model or app. */
async function didPeopleWorkIn(workspace: string): Promise<boolean> {
  const db = path.join(getWorkspaceDataDir(workspace), 'db');
  const [automations, ...changes] = await Promise.all([
    fs.readFile(path.join(db, 'planned_executions.json'), 'utf8').catch(orNothing('')),
    ...SHARED_ITEM_KINDS.map(kind => fs.readdir(path.join(db, 'history', kind)).catch(orNothing<string[]>([]))),
  ]);
  return RUNS_FOR_SOMEBODY.test(automations) || changes.some(names => names.length > 0);
}

async function lookEverywhere(): Promise<boolean> {
  for (const workspace of await listKnownWorkspaceNames()) if (await didPeopleWorkIn(workspace)) return true;
  return false;
}

const found = globalThis as typeof globalThis & { __flujo_people_worked_here?: Promise<boolean> };

/**
 * Whether people once signed in here although nothing says so any more: an older FLUJO kept no note, so its list can be
 * gone without a trace beside the workspaces. A copied workspace looks the same, so this is only a reason to ask.
 */
export async function didPeopleSignInBefore(): Promise<boolean> {
  if (isWorkerMode() || await hasSignInFiles()) return false;
  found.__flujo_people_worked_here ??= lookEverywhere().catch(error => {
    delete found.__flujo_people_worked_here;
    throw error;
  });
  return found.__flujo_people_worked_here;
}
