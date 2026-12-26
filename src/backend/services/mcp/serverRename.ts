// Everything that uses an app by its name uses it by the new one after a rename. What is not here asks `./appNames` when it is read.
import { renameAppInChats } from '@/backend/execution/flow/appNamesInChat';
import { renameAppInConsents } from '@/backend/mcpApps/appConsent';
import { renameAppInPermissions } from '@/backend/services/approvals/permissions';
import { appsOfPersona, releasePersonaApp } from '@/backend/services/enduringAgents/personaAppGrants';
import { listPersonaAppGrants, listPersonas } from '@/backend/services/enduringAgents/store';
import { flowService } from '@/backend/services/flow';
import { rewriteSavedFlow } from '@/backend/services/flow/flowRewrite';
import { renameAppInPackages } from '@/backend/services/packages/installRecords';
import { BundledFlujoWorkloadError } from '@/backend/services/security/bundledFlujoWorkload';
import { currentSharedEditor } from '@/backend/services/sharedItems/guard';
import { renameHistory } from '@/backend/services/sharedItems/history';
import { createLogger } from '@/utils/logger';
import { agentWithAppNames, appsNamedInAgent } from '@/utils/shared/appNamesInAgent';
import { runInWriteChain } from '@/utils/storage/backend';
import { currentServerName } from './appNames';
import { McpRuntimeAuthorityRetirementError } from './connection';
import { renameAppInSkillApprovals } from './skillApprovalRegistry';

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
  const names = new Map([[from, to]]);
  const editor = await currentSharedEditor();
  const problems: string[] = [];
  for (const { id } of await flowService.loadFlows()) {
    const problem = await rewriteSavedFlow(id, (agent) => appsNamedInAgent(agent).includes(from), (agent) => agentWithAppNames(agent, names), editor);
    if (problem) problems.push(problem);
  }
  if (problems.length > 0) throw new Error(problems.join(' '));
}

async function renameInAgentsWithMemory(from: string, to: string): Promise<void> {
  await eachByItself(await listPersonas(), async (persona) => {
    if (appsOfPersona(persona, await listPersonaAppGrants(persona.id)).has(from)) await releasePersonaApp(persona.id, from, { replaceWith: to });
  });
}

const renameInAutomations = async (from: string, to: string): Promise<void> =>
  (await import('@/backend/services/scheduler')).getSchedulerService().renameApp(from, to);

const renameInHistory = (from: string, to: string): Promise<void> => renameHistory('mcp-server', from, to);

async function follow(from: string, to: string): Promise<void> {
  renameAppInChats(from, to);
  for (const rename of [
    renameAppInPermissions, renameAppInSkillApprovals, renameAppInConsents, renameInHistory, renameAppInPackages,
    renameInAgents, renameInAgentsWithMemory, renameInAutomations,
  ]) {
    await rename(from, to).catch((error: unknown) => {
      if (isFence(error)) throw error;
      log.warn(`"${from}" is called "${to}" now, but not everything that uses it knows that yet`, error);
    });
  }
}

/**
 * The app has its new name already, so what cannot follow now is only written to the log. Of two new names at once
 * everybody follows the last: one after the other, and each to the name the app has by then.
 */
export const followServerRename = (from: string, to: string): Promise<void> =>
  runInWriteChain('app-renames', async () => follow(from, await currentServerName(to)));
