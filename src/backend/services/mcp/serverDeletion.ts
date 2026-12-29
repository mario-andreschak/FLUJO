import { mcpService } from '@/backend/services/mcp';
import { renamedSince } from '@/backend/services/mcp/appNames';
import { forgetInstallation } from '@/backend/services/mcp/appInstallations';
import { needsFolder, removeDownload } from '@/backend/services/mcp/downloadedFolder';
import { removeMcpbServerFiles } from '@/backend/services/mcp/mcpb/files';
import { deletedServersWithFiles } from '@/backend/services/mcp/retiringServers';
import { loadServerConfigs } from '@/backend/services/mcp/config';
import { flowService } from '@/backend/services/flow';
import { rewriteSavedFlow } from '@/backend/services/flow/flowRewrite';
import { appsOfPersona, releasePersonaApp } from '@/backend/services/enduringAgents/personaAppGrants';
import {
  getPersonaDeletionTombstone,
  listPersonaAppGrants,
  listPersonas,
} from '@/backend/services/enduringAgents/store';
import { recordChange, type SharedEditor } from '@/backend/services/sharedItems/guard';
import { loadSharedItem } from '@/backend/services/sharedItems/load';
import type { PutBack, Replaced } from '@/backend/services/missing/replaced';
import { discardTrashItem, putInTrash } from '@/backend/services/trash';
import { deletedSummary, firstNames } from '@/backend/services/trash/deletedSummary';
import type { Flow } from '@/shared/types/flow';
import type { DeletedSummary } from '@/shared/types/trash';
import type { MCPServerConfig } from '@/shared/types/mcp';
import { planAnswersEvery, type DeletePlan, type UseChoice } from '@/shared/types/deletePlan';
import {
  MCP_SERVER_IN_USE_CODE,
  type McpServerAutomationRole,
  type McpServerDeleteSummary,
  type McpServerUsage,
  type McpServerUse,
} from '@/shared/types/mcp/serverUsage';
import {
  isPersonaControlledPlannedExecution,
  type PlannedExecution,
} from '@/shared/types/plannedExecution';
import { resolveAutoNodeLabel } from '@/shared/utils/nodeLabel';
import { shownNameOf } from '@/backend/services/fleet/shownServerName';
import { appsOfStep, stepUsesApp } from '@/utils/shared/whereUsed';
import { createLogger } from '@/utils/logger';
import { refusal, refusalOf, type Refusal } from '@/shared/refusal';

const log = createLogger('backend/services/mcp/serverDeletion');

/**
 * Deleting a Connected App (MCP server), also while flows, Personas or
 * automations use it (#1389). It goes to the trash. Chats at work keep it until
 * they end, and every other place keeps its reference, so that restoring the
 * app brings all of it back.
 *
 * This is the only way FLUJO deletes an app a person picked;
 * `mcpService.deleteServerConfig` is the raw removal underneath.
 */

export type McpServerDeleteOutcome =
  | { status: 'deleted'; deleted: DeletedSummary; summary?: McpServerDeleteSummary }
  | { status: 'not-found' }
  | { status: 'in-use'; usage: McpServerUsage; changed: boolean }
  | { status: 'refused' } & Refusal;

const MCP_NODE_LABEL = 'MCP Node';

async function schedulerService() {
  return (await import('@/backend/services/scheduler')).getSchedulerService();
}

async function readConfigs(): Promise<MCPServerConfig[] | null> {
  const configs = await loadServerConfigs();
  return Array.isArray(configs) ? configs : null;
}

function boundSteps(flow: Pick<Flow, 'nodes'>, serverName: string): number {
  return flow.nodes.filter((node) => stepUsesApp(node, serverName)).length;
}

/**
 * How a switched-on automation uses `serverName`. A switched-off automation
 * calls nothing, and its editor asks for another app when its app is gone.
 */
function automationRole(execution: PlannedExecution, serverName: string): McpServerAutomationRole | null {
  if (!execution.enabled || execution.personaRetired || execution.personaArchived) return null;
  const trigger = execution.trigger;
  if (trigger.type === 'mcp-poll' && trigger.serverName === serverName) return 'polls';
  if (trigger.type === 'mcp-event' && trigger.serverName === serverName) return 'listens';
  return null;
}

const flowKey = (flowId: string) => `flow:${flowId}`;
const personaKey = (personaId: string) => `persona:${personaId}:app`;
const automationKey = (executionId: string, role: McpServerAutomationRole) => `automation:${executionId}:${role}`;

/** Every place that uses an app, by the name of the app. */
export async function findUsesOfApps(): Promise<Map<string, McpServerUse[]>> {
  const uses = new Map<string, McpServerUse[]>();
  const add = (serverName: string, use: McpServerUse) => uses.set(serverName, [...uses.get(serverName) ?? [], use]);

  const personaNames = new Map<string, string>();
  for (const persona of await listPersonas()) {
    if (await getPersonaDeletionTombstone(persona.id)) continue;
    personaNames.set(persona.id, persona.name);
    for (const serverName of appsOfPersona(persona, await listPersonaAppGrants(persona.id))) {
      add(serverName, {
        key: personaKey(persona.id),
        place: { kind: 'persona-app', personaId: persona.id, personaName: persona.name },
        canRemove: true,
      });
    }
  }

  for (const flow of await flowService.loadFlows()) {
    const personaId = flow.personaOwnership?.personaId;
    const personaName = personaId && personaNames.get(personaId);
    for (const serverName of new Set(flow.nodes.flatMap(appsOfStep))) {
      add(serverName, {
        key: flowKey(flow.id),
        place: {
          kind: 'flow', flowId: flow.id, flowName: flow.name || flow.id, steps: boundSteps(flow, serverName),
          ...(personaName ? { personaId, personaName } : {}),
        },
        canRemove: true,
      });
    }
  }

  for (const execution of await (await schedulerService()).listConfigs()) {
    const serverName = 'serverName' in execution.trigger ? execution.trigger.serverName : undefined;
    const role = serverName && automationRole(execution, serverName);
    if (!role) continue;
    add(serverName, {
      key: automationKey(execution.id, role),
      place: {
        kind: 'automation',
        executionId: execution.id,
        automationName: execution.name,
        role,
        personaControlled: isPersonaControlledPlannedExecution(execution),
      },
      canRemove: true,
    });
  }

  return uses;
}

/** Every place that uses `serverName`, or `null` when no such app is configured. */
export async function findMcpServerUsage(serverName: string): Promise<McpServerUsage | null> {
  const configs = await readConfigs();
  if (!configs) throw new Error('The apps could not be read right now. Try again in a moment.');
  if (!configs.some((config) => config.name === serverName)) return null;
  return { serverName, uses: (await findUsesOfApps()).get(serverName) ?? [] };
}

const isAutomation = ({ place }: McpServerUse) => place.kind === 'automation';

/** The automations that wait for an app which is not here, by the name of the app. Everything else works without its app. */
export async function findAutomationsOfMissingApps(): Promise<Map<string, McpServerUse[]>> {
  const configs = await readConfigs();
  if (!configs) throw new Error('The apps could not be read right now. Try again in a moment.');
  const uses = await findUsesOfApps();
  for (const { name } of configs) uses.delete(name);
  return new Map([...uses].map(([name, all]) => [name, all.filter(isAutomation)] as const).filter(([, automations]) => automations.length > 0));
}

/** Gives every automation that waits for an app which is not here another one. Returns `undefined` when none waits for it. */
export async function replaceMissingApp(serverName: string, replaceWith: string): Promise<Replaced | undefined> {
  const uses = (await findAutomationsOfMissingApps()).get(serverName);
  if (!uses) return undefined;
  const plan: DeletePlan = { choices: Object.fromEntries(uses.map(({ key }) => [key, { replaceWith }])) };
  const summary: McpServerDeleteSummary = { flows: [], personas: [], automations: [], turnedOffAutomations: [] };
  const putBack: PutBack[] = [];
  const error = checkReplacements({ serverName, uses }, plan, await readConfigs() ?? [])
    ?? await moveAutomations(serverName, uses, plan, summary, putBack);
  return { automations: summary.automations, agents: [], putBack, ...(error ? { error } : {}) };
}

/** Whether carrying out this delete changes Personas, which their own pages allow only from this computer. */
export function mcpServerDeleteTouchesPersonas(usage: McpServerUsage): { personas: boolean; personaAutomations: boolean } {
  return {
    personas: usage.uses.some((use) => use.place.kind === 'persona-app'
      || (use.place.kind === 'flow' && Boolean(use.place.personaName))),
    personaAutomations: usage.uses.some((use) => use.place.kind === 'automation' && use.place.personaControlled),
  };
}

function placeName(use: McpServerUse): string {
  switch (use.place.kind) {
    case 'flow':
      return `flow "${use.place.flowName}"`;
    case 'persona-app':
      return `Persona "${use.place.personaName}"`;
    case 'automation':
      return `automation "${use.place.automationName}"`;
  }
}

function inUseMessage(usage: McpServerUsage): string {
  const names = [...new Set(usage.uses.map(placeName))];
  return `Connected App "${usage.serverName}" is still used by ${names.join(', ')}. Choose another app for each place, or take the app away from it, and delete again.`;
}

export function mcpServerInUseBody(usage: McpServerUsage, changed = false) {
  return {
    error: changed
      ? 'Something changed while you were choosing. Check the choices again.'
      : inUseMessage(usage),
    code: MCP_SERVER_IN_USE_CODE,
    usage,
    ...(changed ? { changed: true } : {}),
  };
}

function checkReplacements(usage: McpServerUsage, plan: DeletePlan, configs: readonly MCPServerConfig[]): string | null {
  for (const use of usage.uses) {
    const choice = plan.choices[use.key];
    if (!('replaceWith' in choice)) continue;
    const target = choice.replaceWith;
    if (target === usage.serverName) return 'Choose a different app than the one you are deleting.';
    const config = configs.find((candidate) => candidate.name === target);
    if (!config) return `The app chosen for ${placeName(use)} no longer exists. Choose another one.`;
    if (use.place.kind === 'persona-app' && config.disabled === true) {
      return `"${target}" is turned off. Choose an app that is on for ${placeName(use)}.`;
    }
  }
  return null;
}

/** Point every step that uses `serverName` at `replacement`, or leave it without an app. */
export function rewriteBoundSteps(flow: Flow, serverName: string, replacement: string | null): Flow {
  return {
    ...flow,
    nodes: flow.nodes.map((node) => {
      const current = node.data?.properties;
      if (!current || current.boundServer !== serverName) return node;
      const isMcpStep = (node.data?.type ?? node.type) === 'mcp';
      const properties: Record<string, unknown> = { ...current };
      if (replacement) {
        properties.boundServer = replacement;
      } else {
        delete properties.boundServer;
        if (isMcpStep) {
          delete properties.enabledTools;
          delete properties.toolParameterPresets;
        }
      }
      const label = isMcpStep
        ? resolveAutoNodeLabel({
            currentLabel: node.data?.label,
            nameIsCustom: current.nameIsCustom === true,
            defaultLabel: MCP_NODE_LABEL,
            previousAutoLabel: serverName,
            nextAutoLabel: replacement ?? MCP_NODE_LABEL,
          })
        : node.data?.label;
      return { ...node, data: { ...node.data, label, properties } };
    }),
  };
}

function automationPatch(execution: PlannedExecution, choice: UseChoice): Partial<PlannedExecution> {
  if (!('replaceWith' in choice)) return { enabled: false };
  const trigger = execution.trigger;
  return trigger.type === 'mcp-poll' || trigger.type === 'mcp-event'
    ? { trigger: { ...trigger, serverName: choice.replaceWith } }
    : {};
}

function notDeleted(reason: string): string {
  return `${reason} The app was not deleted. Places that were already switched stay switched.`;
}

type Removal = { success: boolean; data?: unknown } & Partial<Refusal>;

/** Another window may give the app a new name in this moment. One that had the name before `askedAt` is another app. */
async function removeServerConfig(serverName: string, askedAt: number, beforeChange?: () => Promise<void>): Promise<Removal> {
  try {
    const result: Removal = await mcpService.deleteServerConfig(serverName, beforeChange);
    const nameNow = result.code === 'app-gone' ? renamedSince(await readConfigs() ?? [], serverName, askedAt) : undefined;
    return nameNow ? await removeServerConfig(nameNow, askedAt, beforeChange) : result;
  } catch (error) {
    // The config may have been removed before the follow-up cleanup failed.
    const configs = await readConfigs();
    if (configs && !configs.some((config) => config.name === serverName)) return { success: true };
    return { success: false, ...refusalOf(error) };
  }
}

/** What needs another app once this one is gone, by name. A step without it says so itself; Personas work without it. */
export function needingAnotherApp(usage: McpServerUsage): string[] {
  return usage.uses.flatMap(({ place }) => (place.kind === 'automation' ? [place.automationName] : []));
}

/** The agents that use the app and work without it once it is gone, by name. One that belongs to an agent with memory goes by that name. */
function goingOnWithout(usage: McpServerUsage): string[] {
  return usage.uses.flatMap(({ place }) => (place.kind === 'flow' ? [place.personaName ?? place.flowName] : place.kind === 'persona-app' ? [place.personaName] : []));
}

/** Stops at the first automation that cannot change now and says why. */
async function moveAutomations(serverName: string, uses: readonly McpServerUse[], plan: DeletePlan, summary: McpServerDeleteSummary, putBack?: PutBack[]): Promise<string | undefined> {
  for (const { place, key } of uses) {
    if (place.kind !== 'automation') continue;
    const scheduler = await schedulerService();
    const execution = await scheduler.get(place.executionId);
    if (!execution || !automationRole(execution, serverName)) continue;
    const patch = automationPatch(execution, plan.choices[key]);
    const result = await scheduler.update(execution.id, patch);
    if (result.error) return `Could not change automation "${execution.name}": ${result.error}.`;
    summary.automations.push(execution.name);
    if (result.execution) putBack?.push({ kind: 'automation', id: execution.id, name: execution.name, before: execution, changed: result.execution });
    if (patch.enabled === false) summary.turnedOffAutomations.push(execution.name);
  }
  return undefined;
}

async function moveServerToTrash(
  config: MCPServerConfig,
  askedAt: number,
  usage: McpServerUsage | null | void,
  editor: SharedEditor | null,
  trashParentId?: string,
  beforeChange?: () => Promise<void>,
): Promise<McpServerDeleteOutcome> {
  const serverName = config.name;
  const deleted = deletedSummary((flow) => boundSteps(flow, serverName) > 0, usage ? needingAnotherApp(usage) : []);
  const without = usage ? goingOnWithout(usage) : [];
  let trash = await putInTrash({
    kind: 'mcp-server', itemId: serverName, label: await shownNameOf(serverName, config), payload: config, parentId: trashParentId,
  });
  const before = editor ? await loadSharedItem('mcp-server', serverName) : null;
  const result = await removeServerConfig(serverName, askedAt, beforeChange);
  if (!result.success) {
    await discardTrashItem(trash.id);
    if (result.code === 'app-gone') return { status: 'not-found' };
    return { status: 'refused', ...refusalOf(result, 'Failed to delete the app.') };
  }
  const removed = result.data && typeof result.data === 'object' && 'name' in result.data
    ? (result.data as MCPServerConfig)
    : config;
  if (JSON.stringify(removed) !== JSON.stringify(config)) {
    const updatedTrash = await putInTrash({
      kind: 'mcp-server', itemId: removed.name, label: await shownNameOf(removed.name, removed), payload: removed, parentId: trashParentId,
    });
    await discardTrashItem(trash.id);
    trash = updatedTrash;
  }
  await recordChange(editor, { kind: 'mcp-server', itemId: removed.name, action: 'deleted', before, after: null });
  return { status: 'deleted', deleted: { ...deleted, trashId: trash.id, ...(without.length ? { goOnWithout: firstNames(without) } : {}) } };
}

/** A window shows a new name only some moments later. Until then the person deletes the app under the name they see. */
const SHOWN_LATER_MS = 10_000;

/**
 * Moves an app to the trash. Without a plan nothing else changes: steps
 * that use the app and automations that wait for it say that they need another
 * one, Personas work without it, and all of them have it again as soon as the app
 * is restored. With a plan the person's choices are carried out first.
 */
export async function deleteMcpServerAndMoveUses(
  serverName: string,
  plan: DeletePlan | null,
  editor: SharedEditor | null,
  trashParentId?: string,
  beforeChange?: () => Promise<void>,
): Promise<McpServerDeleteOutcome> {
  const askedAt = Date.now();
  const configs = await readConfigs();
  if (!configs) return { status: 'refused', ...refusal('apps-not-readable', 'The apps could not be read right now. Nothing was deleted. Try again in a moment.') };
  const called = (name: string | undefined) => configs.find((candidate) => candidate.name === name);
  const config = called(renamedSince(configs, serverName, askedAt) ?? serverName)
    ?? called(renamedSince(configs, serverName, askedAt - SHOWN_LATER_MS));
  if (!config) return { status: 'not-found' };
  serverName = config.name;
  if (!plan) {
    const usage = await findMcpServerUsage(serverName)
      .catch((error: unknown) => log.warn('Could not find out what uses the deleted app', { serverName, error }));
    return moveServerToTrash(config, askedAt, usage, editor, trashParentId, beforeChange);
  }
  const usage = await findMcpServerUsage(serverName);
  if (!usage) return { status: 'not-found' };
  const effectivePlan: DeletePlan = plan;
  if (!planAnswersEvery(usage.uses, effectivePlan)) return { status: 'in-use', usage, changed: true };
  const replacementError = checkReplacements(usage, effectivePlan, configs);
  if (replacementError) return { status: 'refused', ...refusal('MCP_SERVER_DELETE_REFUSED', replacementError) };

  const summary: McpServerDeleteSummary = { flows: [], personas: [], automations: [], turnedOffAutomations: [] };

  for (const use of usage.uses) {
    if (use.place.kind !== 'flow') continue;
    const choice = effectivePlan.choices[use.key];
    const replacement = 'replaceWith' in choice ? choice.replaceWith : null;
    const error = await rewriteSavedFlow(
      use.place.flowId,
      (flow) => boundSteps(flow, serverName) > 0,
      (flow) => rewriteBoundSteps(flow, serverName, replacement),
      editor,
    );
    if (error) return { status: 'refused', error: notDeleted(error) };
    summary.flows.push(use.place.flowName);
  }

  for (const use of usage.uses) {
    if (use.place.kind !== 'persona-app') continue;
    try {
      const released = await releasePersonaApp(use.place.personaId, serverName, effectivePlan.choices[use.key]);
      if (released.changed) summary.personas.push(use.place.personaName);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      return { status: 'refused', error: notDeleted(`Could not change Persona "${use.place.personaName}": ${reason}`) };
    }
  }

  const stopped = await moveAutomations(serverName, usage.uses, effectivePlan, summary);
  if (stopped) return { status: 'refused', error: notDeleted(stopped) };

  const remaining = await findMcpServerUsage(serverName);
  if (!remaining) return { status: 'not-found' };
  const outcome = await moveServerToTrash(config, askedAt, remaining, editor, trashParentId, beforeChange);
  if (outcome.status !== 'deleted') return outcome;
  log.info('Connected App deleted after moving the places that used it', {
    serverName,
    flows: summary.flows.length,
    personas: summary.personas.length,
    automations: summary.automations.length,
  });
  return { ...outcome, summary };
}

/** Removes the files FLUJO unpacked or downloaded for a deleted app once no saved, deleted or still running app needs them. */
export async function releaseServerFiles({ rootPath, source }: MCPServerConfig, exceptTrashId?: string): Promise<void> {
  if (!rootPath) return;
  const otherApps = async () => {
    const configs = await mcpService.loadServerConfigs();
    if (!Array.isArray(configs)) throw new Error(configs.error);
    return [...configs, ...await deletedServersWithFiles(exceptTrashId)];
  };
  const others = await otherApps();
  if (others.some((app) => app.rootPath === rootPath)) return;
  await forgetInstallation(rootPath);
  if (source?.type !== 'mcpb') await removeDownload(rootPath, otherApps).catch((error) => log.warn('The folder of a deleted app stays', { rootPath, error }));
  else if (!(await Promise.all(others.map((app) => needsFolder(app, rootPath)))).includes(true)) await removeMcpbServerFiles(rootPath);
}
