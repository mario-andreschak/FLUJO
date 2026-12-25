import { mcpService } from '@/backend/services/mcp';
import { appsForPeople } from '@/backend/services/mcp/appUse';
import type { AppPart, AppParts } from '@/shared/types/referenceSearch';

const firstLine = (text: string | undefined) => text?.trim().split(/\r?\n/)[0];

async function resourcesOf(app: string, conversationId: string | undefined) {
  const resources = [];
  let cursor: string | undefined;
  do {
    const page = await mcpService.listServerResources(app, cursor, conversationId);
    resources.push(...page.resources);
    cursor = page.nextCursor === cursor ? undefined : page.nextCursor;
  } while (cursor);
  return resources;
}

async function partsOf(app: string, conversationId: string | undefined): Promise<AppPart[]> {
  const [{ tools }, resources] = await Promise.all([mcpService.listServerTools(app), resourcesOf(app, conversationId)]);
  return [
    ...tools.map(({ name, description }): AppPart => ({ kind: 'tool', id: name, name, about: firstLine(description) })),
    ...resources.map(({ uri, name, description }): AppPart => ({ kind: 'resource', id: uri, name: name || uri, about: firstLine(description) })),
  ];
}

/** Asks every connected app the person may use at once, in the name of the chat that asks. One that is not connected is not started for this. */
export async function readAppParts(conversationId: string | undefined, report: (parts: AppParts) => void, signal: AbortSignal): Promise<void> {
  const configs = await mcpService.loadServerConfigs();
  const connected = Array.isArray(configs) ? configs.filter(({ name, disabled }) => !disabled && mcpService.getClient(name)) : [];
  const forPeople = await appsForPeople(connected);
  const usable = connected.filter(({ name }) => forPeople.get(name)?.use !== 'nothing');
  await Promise.allSettled(usable.map(async ({ name: app }) => {
    const parts = await partsOf(app, conversationId);
    if (parts.length && !signal.aborted) report({ app, parts });
  }));
}
