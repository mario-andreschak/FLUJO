import { mcpService } from '@/backend/services/mcp';
import type { AppPart, AppParts } from '@/shared/types/referenceSearch';

const firstLine = (text: string | undefined) => text?.trim().split(/\r?\n/)[0];

async function partsOf(app: string): Promise<AppPart[]> {
  const [{ tools }, { resources }] = await Promise.all([mcpService.listServerTools(app), mcpService.listServerResources(app)]);
  return [
    ...tools.map(({ name, description }): AppPart => ({ kind: 'tool', id: name, name, about: firstLine(description) })),
    ...resources.map(({ uri, name, description }): AppPart => ({ kind: 'resource', id: uri, name: name || uri, about: firstLine(description) })),
  ];
}

/** Asks every connected app at once. One that is not connected is not started for this. */
export async function readAppParts(report: (parts: AppParts) => void, signal: AbortSignal): Promise<void> {
  const configs = await mcpService.loadServerConfigs();
  const connected = Array.isArray(configs) ? configs.filter(({ name, disabled }) => !disabled && mcpService.getClient(name)) : [];
  await Promise.allSettled(connected.map(async ({ name: app }) => {
    const parts = await partsOf(app);
    if (parts.length && !signal.aborted) report({ app, parts });
  }));
}
