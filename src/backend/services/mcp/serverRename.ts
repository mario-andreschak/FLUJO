// Everything that uses an app by its name uses it by the new one after a rename.
import { renameAppInChats } from '@/backend/execution/flow/appNamesInChat';
import { runWithoutAccountPrincipal } from '@/backend/services/accounts/context';
import { renameAppInPermissions } from '@/backend/services/approvals/permissions';
import { appsOfPersona, releasePersonaApp } from '@/backend/services/enduringAgents/personaAppGrants';
import { listPersonaAppGrants, listPersonas } from '@/backend/services/enduringAgents/store';
import { flowService } from '@/backend/services/flow';
import { BundledFlujoWorkloadError } from '@/backend/services/security/bundledFlujoWorkload';
import { createLogger } from '@/utils/logger';
import { McpRuntimeAuthorityRetirementError } from './connection';

const log = createLogger('backend/services/mcp/serverRename');

/** One that cannot follow now keeps none of the others from it. */
async function eachByItself<Item extends { id: string }>(items: readonly Item[], follow: (item: Item) => Promise<unknown>): Promise<void> {
  for (const item of items) {
    await follow(item).catch((error: unknown) => {
      if (isFence(error)) throw error;
      log.warn('Something that uses a renamed app does not know its new name yet', { id: item.id, error });
    });
  }
}

const isFence = (error: unknown): boolean => error instanceof BundledFlujoWorkloadError || error instanceof McpRuntimeAuthorityRetirementError;

async function renameInAgents(from: string, to: string): Promise<void> {
  const migration = await flowService.migrateMcpServerReferences(from, to);
  if (!migration.success) throw new Error(migration.error);
}

async function renameInAgentsWithMemory(from: string, to: string): Promise<void> {
  await eachByItself(await listPersonas(), async (persona) => {
    if (appsOfPersona(persona, await listPersonaAppGrants(persona.id)).has(from)) await releasePersonaApp(persona.id, from, { replaceWith: to });
  });
}

/** The automation goes on for the person who set it up, whoever renames the app. Those of a deleted agent never run again. */
const renameInAutomations = (from: string, to: string): Promise<void> => runWithoutAccountPrincipal(async () => {
  const { getSchedulerService } = await import('@/backend/services/scheduler');
  const scheduler = getSchedulerService();
  await eachByItself(await scheduler.listConfigs(), async ({ id, trigger, personaRetired, personaArchived }) => {
    if ((trigger.type !== 'mcp-poll' && trigger.type !== 'mcp-event') || trigger.serverName !== from || personaRetired || personaArchived) return;
    const { error } = await scheduler.update(id, { trigger: { ...trigger, serverName: to } });
    if (error) throw new Error(error);
  });
});

/** The app has its new name already, so what cannot follow now is only written to the log. */
export async function followServerRename(from: string, to: string): Promise<void> {
  renameAppInChats(from, to);
  for (const follow of [renameAppInPermissions, renameInAgents, renameInAgentsWithMemory, renameInAutomations]) {
    await follow(from, to).catch((error: unknown) => {
      if (isFence(error)) throw error;
      log.warn(`"${from}" is called "${to}" now, but not everything that uses it knows that yet`, error);
    });
  }
}
