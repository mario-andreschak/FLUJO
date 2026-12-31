import { restoreA2APeer, type StoredA2APeerRecord } from '@/backend/services/a2a/peers';
import { flowService } from '@/backend/services/flow';
import { restoreHarnessRun } from '@/backend/services/harness/service';
import { mcpService } from '@/backend/services/mcp';
import { agentAsNow, currentAppNames } from '@/backend/services/mcp/appNames';
import { modelService } from '@/backend/services/model';
import type { DeletedModel } from '@/backend/services/model/catalogAdmission';
import { shiftPackageAppNames } from '@/backend/services/packages/installRecords';
import { restoreInstalledPackage, type DeletedPackage } from '@/backend/services/packages/installPackage';
import { withPackageOperation } from '@/backend/services/packages/packageOperations';
import { getSchedulerService } from '@/backend/services/scheduler';
import type { ClearedStarts } from '@/backend/services/scheduler/startLine';
import { currentSharedEditor, recordChange } from '@/backend/services/sharedItems/guard';
import type { SharedItemKind } from '@/backend/services/sharedItems/kinds';
import { loadSharedItem } from '@/backend/services/sharedItems/load';
import { ticketService } from '@/backend/services/ticket';
import {
  restorePersonaCreationDraft,
  restorePersonaFromTrash,
  restorePersonaWorkItems,
  restoreRoleFromTrash,
  type DeletedPersonaTasks,
} from '@/backend/services/enduringAgents';
import { appsOfPersona, releasePersonaApp } from '@/backend/services/enduringAgents/personaAppGrants';
import { pumpPersonaFlowDispatches } from '@/backend/services/enduringAgents/personaDispatcher';
import { listPersonaAppGrants } from '@/backend/services/enduringAgents/store';
import type { Persona, PersonaCreationDraft, RoleDefinition } from '@/shared/types/enduringAgent';
import type { Flow } from '@/shared/types/flow';
import type { HarnessRun } from '@/shared/types/harness';
import type { MCPServerConfig } from '@/shared/types/mcp';
import type { PlannedExecution } from '@/shared/types/plannedExecution';
import type { Ticket } from '@/shared/types/ticket';
import { createLogger } from '@/utils/logger';
import { agentWithAppNames } from '@/utils/shared/appNamesInAgent';
import { remapFlowModelBindings } from '@/utils/shared/flowModelReplacement';
import { loadTrashItem, restoreTrashItem, type TrashEntry } from './index';

const log = createLogger('backend/services/trash/entityRestore');

/** Runs after the thing is back, so nothing here may fail the restore. */
async function noteRestored(kind: SharedItemKind, itemId: string): Promise<void> {
  const editor = await currentSharedEditor();
  if (!editor) return;
  const after = await loadSharedItem(kind, itemId);
  await recordChange(editor, { kind, itemId, action: 'restored', before: null, after });
}

/** An agent with memory knows its apps by the names they had when it was deleted. */
async function restorePersona(persona: Persona, deletedAt: number): Promise<void> {
  await restorePersonaFromTrash(persona);
  const apps = appsOfPersona(persona, await listPersonaAppGrants(persona.id));
  for (const [before, now] of await currentAppNames(apps, deletedAt)) await releasePersonaApp(persona.id, before, { replaceWith: now });
  void pumpPersonaFlowDispatches(persona.id)
    .catch(error => log.warn(`What waited for the agent ${persona.id} could not go on when it came back`, error));
}

/** Brings a deleted thing back through the service that owns it. All of a package comes back in one turn. */
export async function restoreDeletedEntity(id: string): Promise<TrashEntry | null> {
  const item = await loadTrashItem<DeletedPackage>(id);
  return item?.kind === 'package' ? withPackageOperation(item.payload.packageName, () => bringBack(id)) : bringBack(id);
}

function remapRestoredFlow(
  agent: Flow,
  flows: ReadonlyMap<string, string>,
  models: ReadonlyMap<string, { id: string; name: string }>,
  servers: ReadonlyMap<string, string>,
): Flow {
  if (flows.size === 0 && models.size === 0 && servers.size === 0) return agent;
  let next: Flow = servers.size > 0 ? agentWithAppNames(agent, servers) : agent;
  if (flows.size > 0 && Array.isArray(next.nodes)) {
    next = {
      ...next,
      nodes: next.nodes.map((node) => {
        const props = node.data?.properties;
        if (!props) return node;
        const patched = { ...props };
        let changed = false;
        for (const key of ['subflowId', 'subFlowId', 'flowId'] as const) {
          const val = patched[key];
          if (typeof val === 'string' && flows.has(val)) {
            patched[key] = flows.get(val);
            changed = true;
          }
        }
        const parallelIds = patched.parallelSubflowIds;
        if (Array.isArray(parallelIds)) {
          const mapped = parallelIds.map((id: unknown) =>
            typeof id === 'string' && flows.has(id) ? flows.get(id)! : id,
          );
          if (mapped.some((id, idx) => id !== parallelIds[idx])) {
            patched.parallelSubflowIds = mapped;
            changed = true;
          }
        }
        return changed ? { ...node, data: { ...node.data, properties: patched } } : node;
      }),
    };
  }
  if (models.size > 0) {
    next = remapFlowModelBindings(next, Object.fromEntries(models)).flow;
    if (next.allowedModels) {
      next = { ...next, allowedModels: next.allowedModels.map((id) => models.get(id)?.id ?? id) };
    }
  }
  return next;
}

function remapRestoredAutomation(
  automation: PlannedExecution,
  flows: ReadonlyMap<string, string>,
  models: ReadonlyMap<string, { id: string; name: string }>,
  servers: ReadonlyMap<string, string>,
  automations: ReadonlyMap<string, string>,
): PlannedExecution {
  if (flows.size === 0 && models.size === 0 && servers.size === 0 && automations.size === 0) return automation;
  const remapGate = <Gate extends { flowId?: string; modelId?: string }>(gate: Gate): Gate => ({
    ...gate,
    ...(gate.flowId && flows.has(gate.flowId) ? { flowId: flows.get(gate.flowId)! } : {}),
    ...(gate.modelId && models.has(gate.modelId) ? { modelId: models.get(gate.modelId)!.id } : {}),
  });
  let trigger = automation.trigger;
  if (trigger.type === 'mcp-poll') {
    const evaluate =
      trigger.evaluate.mode === 'flow-gate' && flows.has(trigger.evaluate.flowId)
        ? { ...trigger.evaluate, flowId: flows.get(trigger.evaluate.flowId)! }
        : trigger.evaluate.mode === 'llm-gate' && trigger.evaluate.modelId && models.has(trigger.evaluate.modelId)
          ? { ...trigger.evaluate, modelId: models.get(trigger.evaluate.modelId)!.id }
          : trigger.evaluate;
    trigger = {
      ...trigger,
      ...(servers.has(trigger.serverName) ? { serverName: servers.get(trigger.serverName)! } : {}),
      evaluate,
    };
  } else if (trigger.type === 'mcp-event' && servers.has(trigger.serverName)) {
    trigger = { ...trigger, serverName: servers.get(trigger.serverName)! };
  } else if (trigger.type === 'flow-event') {
    trigger = {
      ...trigger,
      source: {
        ...trigger.source,
        ...(trigger.source.flowId && flows.has(trigger.source.flowId)
          ? { flowId: flows.get(trigger.source.flowId)! }
          : {}),
        ...(trigger.source.executionId && automations.has(trigger.source.executionId)
          ? { executionId: automations.get(trigger.source.executionId)! }
          : {}),
      },
    };
  }
  return {
    ...automation,
    flowId: flows.get(automation.flowId) ?? automation.flowId,
    ...(automation.modelId && models.has(automation.modelId) ? { modelId: models.get(automation.modelId)!.id } : {}),
    ...(automation.aiGate ? { aiGate: remapGate(automation.aiGate) } : {}),
    ...(automation.given?.apps && servers.size > 0
      ? {
          given: {
            ...automation.given,
            apps: automation.given.apps.map((app) =>
              servers.has(app.server) ? { ...app, server: servers.get(app.server)! } : app,
            ),
          },
        }
      : {}),
    trigger,
  };
}

function remapRestoredPackage(
  record: DeletedPackage,
  flows: ReadonlyMap<string, string>,
  models: ReadonlyMap<string, { id: string; name: string }>,
  servers: ReadonlyMap<string, string>,
  automations: ReadonlyMap<string, string>,
): DeletedPackage {
  if (flows.size === 0 && models.size === 0 && servers.size === 0 && automations.size === 0) return record;
  const next = structuredClone(record);
  if (servers.size > 0) shiftPackageAppNames(next, servers);
  if (flows.size > 0 && next.entities?.flows) {
    next.entities.flows = Object.fromEntries(
      Object.entries(next.entities.flows).map(([localId, id]) => [localId, flows.get(id) ?? id]),
    );
    if (next.created?.flows) next.created.flows = next.created.flows.map((id) => flows.get(id) ?? id);
  }
  if (models.size > 0 && next.entities?.models) {
    next.entities.models = Object.fromEntries(
      Object.entries(next.entities.models).map(([name, id]) => [name, models.get(id)?.id ?? id]),
    );
    if (next.created?.models) next.created.models = next.created.models.map((id) => models.get(id)?.id ?? id);
  }
  if (automations.size > 0 && next.entities?.plannedExecutions) {
    next.entities.plannedExecutions = next.entities.plannedExecutions.map((id) => automations.get(id) ?? id);
    if (next.created?.plannedExecutions) {
      next.created.plannedExecutions = next.created.plannedExecutions.map((id) => automations.get(id) ?? id);
    }
  }
  return next;
}

function bringBack(id: string): Promise<TrashEntry | null> {
  const models = new Map<string, { id: string; name: string }>();
  const servers = new Map<string, string>();
  const flows = new Map<string, string>();
  const automations = new Map<string, string>();
  const shared = async (kind: SharedItemKind, restored: Promise<string>) => {
    const itemId = await restored;
    await noteRestored(kind, itemId).catch(error => log.warn(`Could not note that ${kind} ${itemId} was restored`, error));
  };
  return restoreTrashItem<unknown>(id, async (payload, entry) => {
    const { kind, deletedAt } = entry;
    if (kind === 'automation') {
      const deleted = payload as PlannedExecution;
      const now = await getSchedulerService().restore(
        remapRestoredAutomation(deleted, flows, models, servers, automations),
        deletedAt,
      );
      if (deleted?.id && typeof now === 'string' && now !== deleted.id) automations.set(deleted.id, now);
      return;
    }
    if (kind === 'automation-starts') return getSchedulerService().restoreStarts(payload as ClearedStarts);
    if (kind === 'ticket') return ticketService.restoreTickets(payload as Ticket[]);
    if (kind === 'persona') return restorePersona(payload as Persona, deletedAt);
    if (kind === 'persona-draft') return restorePersonaCreationDraft(payload as PersonaCreationDraft);
    if (kind === 'persona-role') return restoreRoleFromTrash(payload as RoleDefinition);
    if (kind === 'persona-task') return restorePersonaWorkItems(payload as DeletedPersonaTasks);
    if (kind === 'flow') {
      const deleted = payload as Flow;
      return shared(
        kind,
        agentAsNow(deleted, deletedAt).then(async (named) => {
          const now = await flowService.restoreFlow(remapRestoredFlow(named, flows, models, servers), entry);
          if (deleted?.id && now && now !== deleted.id) flows.set(deleted.id, now);
          return now;
        }),
      );
    }
    if (kind === 'mcp-server') {
      const deleted = payload as MCPServerConfig;
      return shared(
        kind,
        mcpService.restoreServerConfig(deleted).then((now) => {
          if (deleted?.name && now && now !== deleted.name) servers.set(deleted.name, now);
          return now;
        }),
      );
    }
    if (kind === 'model') {
      const deleted = payload as DeletedModel;
      return shared(
        kind,
        modelService.restoreModel(deleted).then((now) => {
          if (deleted?.model?.id && now && now !== deleted.model.id) {
            models.set(deleted.model.id, { id: now, name: deleted.model.name });
          }
          return now;
        }),
      );
    }
    if (kind === 'harness-run') return restoreHarnessRun(payload as HarnessRun);
    if (kind === 'outside-agent') return restoreA2APeer(payload as StoredA2APeerRecord);
    if (kind === 'package') {
      return restoreInstalledPackage(
        remapRestoredPackage(payload as DeletedPackage, flows, models, servers, automations),
        deletedAt,
      );
    }
    throw new Error(`FLUJO cannot restore "${kind}"`);
  });
}
