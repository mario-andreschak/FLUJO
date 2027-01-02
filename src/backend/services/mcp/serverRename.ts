// Everything that uses an app by its name uses it by the new one after a rename. What is not here asks `./appNames` when it is read.
import { renameAppInChats } from '@/backend/execution/flow/appNamesInChat';
import { renameAppInConsents } from '@/backend/mcpApps/appConsent';
import { renameAppInPermissions } from '@/backend/services/approvals/permissions';
import { renameAppOnDashboards } from '@/backend/services/dashboard';
import { appsOfPersona, releasePersonaApp } from '@/backend/services/enduringAgents/personaAppGrants';
import { listPersonaAppGrants, listPersonas } from '@/backend/services/enduringAgents/store';
import { renameAppInStep } from '@/backend/services/fleet/inStepStore';
import { flowService } from '@/backend/services/flow';
import { rewriteSavedFlow } from '@/backend/services/flow/flowRewrite';
import { renameAppInPackages } from '@/backend/services/packages/installRecords';
import { BundledFlujoWorkloadError } from '@/backend/services/security/bundledFlujoWorkload';
import { currentSharedEditor } from '@/backend/services/sharedItems/guard';
import { renameHistory } from '@/backend/services/sharedItems/history';
import { createLogger } from '@/utils/logger';
import { agentWithAppNames, appsNamedInAgent } from '@/utils/shared/appNamesInAgent';
import { runInWriteChain } from '@/utils/storage/backend';
import { namesStillUsed, withNamesLeft } from './appNames';
import { loadServerConfigs, saveConfig } from './config';
import { McpRuntimeAuthorityRetirementError } from './connection';
import { withServerConfigTurn } from './serverConfigTurn';
import { renameAppInSkillApprovals } from './skillApprovalRegistry';

const log = createLogger('backend/services/mcp/serverRename');

const isFence = (error: unknown): boolean => error instanceof BundledFlujoWorkloadError || error instanceof McpRuntimeAuthorityRetirementError;

/** One that cannot follow now keeps none of the others from it. */
async function eachByItself<Item>(items: readonly Item[], follow: (item: Item) => Promise<unknown>): Promise<void> {
  const problems: unknown[] = [];
  for (const item of items) {
    await follow(item).catch((error: unknown) => {
      if (isFence(error)) throw error;
      problems.push(error);
    });
  }
  if (problems.length > 0) throw new AggregateError(problems, problems.map(String).join(' '));
}

async function renameInAgents(from: string, to: string): Promise<void> {
  const names = new Map([[from, to]]);
  const editor = await currentSharedEditor();
  await eachByItself(await flowService.loadFlows(), async ({ id }) => {
    const problem = await rewriteSavedFlow(id, (agent) => appsNamedInAgent(agent).includes(from), (agent) => agentWithAppNames(agent, names), editor);
    if (problem) throw new Error(problem);
  });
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
  await eachByItself([
    renameAppInPermissions, renameAppInSkillApprovals, renameAppInConsents, renameInHistory, renameAppInPackages, renameAppInStep,
    renameAppOnDashboards, renameInAgents, renameInAgentsWithMemory, renameInAutomations,
  ], (rename) => rename(from, to));
}

/**
 * The apps have their new names already. Whatever cannot follow now, and what FLUJO stopped in between, follows with the
 * next rename, the next start or a minute later. One after the other, and each to the name the app has by then.
 */
export async function followServerRenames(): Promise<void> {
  if ((await namesStillUsed()).length === 0) return;
  const followed = await runInWriteChain('app-renames', async () => {
    const done: { from: string; until: number }[] = [];
    for (const { from, to, until } of await namesStillUsed()) {
      const hasFollowed = from === to || await follow(from, to).then(() => true, (error: unknown) => {
        if (isFence(error)) throw error;
        log.warn(`"${from}" is called "${to}" now, but not everything that uses it knows that yet`, error);
        return false;
      });
      if (hasFollowed) done.push({ from, until });
    }
    return done;
  });
  if (followed.length === 0) return;
  await withServerConfigTurn(async (turn) => {
    const apps = await loadServerConfigs();
    if (!Array.isArray(apps)) return;
    const isLeft = (former: { name: string; until: number }) => followed.some(({ from, until }) => from === former.name && until === former.until);
    await saveConfig(new Map(apps.map((app) => [app.name, withNamesLeft(app, isLeft)])), turn);
  });
}
