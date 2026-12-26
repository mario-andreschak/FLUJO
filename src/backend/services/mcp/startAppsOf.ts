import { listWorkspaces, runWithWorkspace } from '@/utils/workspace';
import { mcpService } from '.';
import { computerOf } from './appsThere';

async function eachAppOf(machineId: string, look: (name: string) => Promise<unknown>): Promise<void> {
  for (const workspace of await listWorkspaces()) {
    await runWithWorkspace(workspace.name, async () => {
      const configs = await mcpService.loadServerConfigs();
      if (!Array.isArray(configs)) return;
      await Promise.all(configs.filter((config) => computerOf(config) === machineId).map(({ name }) => look(name)));
    });
  }
}

/** A computer is back: its apps that waited for it start again, so the next work finds them and the page Apps shows them. */
export const startAppsOf = (machineId: string) => eachAppOf(machineId, async (name) => {
  if ((await mcpService.getServerStatus(name)).away) await mcpService.connectServer(name);
});

/** A computer was disconnected: its apps say so, also when nobody works with them. */
export const lookAtAppsOf = (machineId: string) => eachAppOf(machineId, async (name) => {
  if ((await mcpService.getServerStatus(name)).status === 'connected') await mcpService.forceReconnect(name);
});
