import { mcpFolderAccessOf } from '@/shared/config/mcpFolderAccess';
import type { Settings } from '@/shared/types/storage';
import { workspaceAdminStepRefused } from './workspaceAdminStep';

/**
 * The settings that decide how far people and programs reach: which folders tool servers may use,
 * who may talk to a model without an agent, and who may open this FLUJO over the network.
 */
function settingsReach(settings: unknown): string {
  const { modelAccess, network } = (settings ?? {}) as Partial<Settings>;
  return JSON.stringify([
    mcpFolderAccessOf(settings),
    modelAccess?.directModelCalls !== false,
    modelAccess?.quickChat !== false,
    network?.exposure ?? 'localhost',
    network?.allowAllMcpAppContent === true,
  ]);
}

/**
 * In a team workspace every editor changes the settings; only a change of reach needs its owner or
 * an admin. `before` is undefined when the saved settings cannot be read, so nobody can tell.
 */
export async function settingsChangeRefused(before: { value: unknown } | undefined, after: unknown): Promise<Response | null> {
  if (before && settingsReach(before.value) === settingsReach(after)) return null;
  return workspaceAdminStepRefused();
}
