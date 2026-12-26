import { listWorkspaces, runWithWorkspace } from '@/utils/workspace';
import { mcpService } from '.';
import { computerOf } from './appsThere';

/** A computer is back: its apps that waited for it start again, so the next work finds them and the page Apps shows them. */
export async function startAppsOf(machineId: string): Promise<void> {
  for (const workspace of await listWorkspaces()) {
    await runWithWorkspace(workspace.name, async () => {
      const configs = await mcpService.loadServerConfigs();
      if (!Array.isArray(configs)) return;
      await Promise.all(configs.filter((config) => computerOf(config) === machineId).map(async ({ name }) => {
        if ((await mcpService.getServerStatus(name)).away) await mcpService.connectServer(name);
      }));
    });
  }
}
