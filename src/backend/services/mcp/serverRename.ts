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

async function renameInAgents(from: string, to: string): Promise<void> {
  const migration = await flowService.migrateMcpServerReferences(from, to);
  if (!migration.success) throw new Error(migration.error);
}

async function renameInAgentsWithMemory(from: string, to: string): Promise<void> {
  for (const persona of await listPersonas()) {
    if (appsOfPersona(persona, await listPersonaAppGrants(persona.id)).has(from)) await releasePersonaApp(persona.id, from, { replaceWith: to });
  }
}

/** The automation goes on for the person who set it up, whoever renames the app. */
const renameInAutomations = (from: string, to: string): Promise<void> => runWithoutAccountPrincipal(async () => {
  const { getSchedulerService } = await import('@/backend/services/scheduler');
  const scheduler = getSchedulerService();
  for (const { id, trigger } of await scheduler.listConfigs()) {
    if ((trigger.type !== 'mcp-poll' && trigger.type !== 'mcp-event') || trigger.serverName !== from) continue;
    const { error } = await scheduler.update(id, { trigger: { ...trigger, serverName: to } });
    if (error) throw new Error(error);
  }
});

/** The app has its new name already, so what cannot follow now is only written to the log. */
export async function followServerRename(from: string, to: string): Promise<void> {
  renameAppInChats(from, to);
  for (const follow of [renameAppInPermissions, renameInAgents, renameInAgentsWithMemory, renameInAutomations]) {
    await follow(from, to).catch((error: unknown) => {
      if (error instanceof BundledFlujoWorkloadError || error instanceof McpRuntimeAuthorityRetirementError) throw error;
      log.warn(`"${from}" is called "${to}" now, but not everything that uses it knows that yet`, error);
    });
  }
}
