import { flowService } from '@/backend/services/flow';
import { rewriteSavedFlow } from '@/backend/services/flow/flowRewrite';
import { mcpService } from '@/backend/services/mcp';
import { cancelServerRetirement } from '@/backend/services/mcp/mcpLeasePool';
import { getSchedulerService } from '@/backend/services/scheduler';
import type { Flow } from '@/shared/types/flow';
import type { MCPServerConfig } from '@/shared/types/mcp';
import type { Model } from '@/shared/types/model';
import type { PlannedExecution } from '@/shared/types/plannedExecution';
import { StorageKey } from '@/shared/types/storage';
import { loadItem, saveItem } from '@/utils/storage/backend';
import { restoreTrashItem, type TrashEntry } from './index';

interface ReferencePayload<T> {
  item: T;
  references?: {
    flows?: Flow[];
    automations?: PlannedExecution[];
    fallbackPolicies?: Model[];
    models?: Model[];
    servers?: Record<string, unknown>;
    plannedExecutions?: PlannedExecution[];
  };
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

function restoreFlowReference(current: Flow, snapshot: Flow, entry: TrashEntry): Flow {
  const beforeById = new Map(snapshot.nodes.map((node) => [node.id, node]));
  let changed = false;
  const nodes = current.nodes.map((node) => {
    const before = beforeById.get(node.id);
    if (!before) return node;
    let nodeChanged = false;
    const beforeProperties = record(before.data?.properties);
    const properties = { ...record(node.data?.properties) };

    if (entry.kind === 'flow') {
      if (beforeProperties.subflowId === entry.itemId && properties.subflowId === undefined) {
        properties.subflowId = entry.itemId;
        changed = true;
        nodeChanged = true;
      }
      const beforeParallel = Array.isArray(beforeProperties.parallelSubflowIds)
        ? beforeProperties.parallelSubflowIds : [];
      if (beforeParallel.includes(entry.itemId)) {
        const currentParallel = Array.isArray(properties.parallelSubflowIds)
          ? properties.parallelSubflowIds : [];
        if (!currentParallel.includes(entry.itemId)) {
          properties.parallelSubflowIds = [...currentParallel, entry.itemId];
          changed = true;
          nodeChanged = true;
        }
      }
    }

    if (entry.kind === 'mcp-server'
      && beforeProperties.boundServer === entry.itemId
      && properties.boundServer === undefined) {
      properties.boundServer = entry.itemId;
      if (beforeProperties.enabledTools !== undefined) properties.enabledTools = beforeProperties.enabledTools;
      if (beforeProperties.toolParameterPresets !== undefined) {
        properties.toolParameterPresets = beforeProperties.toolParameterPresets;
      }
      changed = true;
      nodeChanged = true;
    }

    if (entry.kind === 'model'
      && beforeProperties.boundModel === entry.itemId
      && properties.boundModel !== entry.itemId) {
      properties.boundModel = entry.itemId;
      if (beforeProperties.modelName !== undefined) properties.modelName = beforeProperties.modelName;
      changed = true;
      nodeChanged = true;
    }

    return nodeChanged ? { ...node, data: { ...node.data, properties } } : node;
  });
  const restoreAllowedModels = entry.kind === 'model' && snapshot.allowedModels?.includes(entry.itemId);
  if (restoreAllowedModels) changed = true;
  return changed
    ? { ...current, nodes, ...(restoreAllowedModels ? { allowedModels: snapshot.allowedModels } : {}) }
    : current;
}

async function restoreReferenceFlows(
  snapshots: Flow[],
  entry: TrashEntry,
): Promise<void> {
  for (const snapshot of snapshots) {
    const error = await rewriteSavedFlow(
      snapshot.id,
      () => true,
      (current) => restoreFlowReference(current, snapshot, entry),
      null,
    );
    if (error) throw new Error(error);
  }
}

async function restoreAutomations(
  snapshots: PlannedExecution[],
  entry: TrashEntry,
): Promise<void> {
  const scheduler = getSchedulerService();
  for (const snapshot of snapshots) {
    const current = await scheduler.get(snapshot.id);
    if (!current) {
      const {
        generationId: _generationId,
        createdAt: _createdAt,
        updatedAt: _updatedAt,
        personaArchived: _personaArchived,
        personaRetired: _personaRetired,
        ...input
      } = snapshot;
      await scheduler.create(input);
      continue;
    }
    const patch: Partial<PlannedExecution> = {};
    if (snapshot.enabled && !current.enabled) patch.enabled = true;
    if (entry.kind === 'flow') {
      if (snapshot.flowId === entry.itemId) patch.flowId = snapshot.flowId;
      if (snapshot.aiGate?.mode === 'flow-gate' && snapshot.aiGate.flowId === entry.itemId) {
        patch.aiGate = snapshot.aiGate;
      }
      if ((snapshot.trigger.type === 'flow-event' && snapshot.trigger.source.flowId === entry.itemId)
        || (snapshot.trigger.type === 'mcp-poll'
          && snapshot.trigger.evaluate.mode === 'flow-gate'
          && snapshot.trigger.evaluate.flowId === entry.itemId)) {
        patch.trigger = snapshot.trigger;
      }
    }
    if (entry.kind === 'mcp-server'
      && (snapshot.trigger.type === 'mcp-poll' || snapshot.trigger.type === 'mcp-event')
      && snapshot.trigger.serverName === entry.itemId) {
      patch.trigger = snapshot.trigger;
    }
    if (Object.keys(patch).length > 0) await scheduler.update(snapshot.id, patch);
  }
}

async function restoreFlow(payload: ReferencePayload<Flow>, entry: TrashEntry): Promise<void> {
  const saved = await flowService.saveFlow(payload.item);
  if (!saved.success) throw new Error(saved.error || 'Could not restore the agent');
  await restoreReferenceFlows(payload.references?.flows ?? [], entry);
  await restoreAutomations(payload.references?.automations ?? [], entry);
}

async function restoreServer(
  payload: ReferencePayload<MCPServerConfig>,
  entry: TrashEntry,
): Promise<void> {
  cancelServerRetirement(payload.item.name);
  const result = await mcpService.updateServerConfig(payload.item.name, payload.item);
  if ('success' in result && result.success === false) {
    throw new Error(result.error || 'Could not restore the app');
  }
  await restoreReferenceFlows(payload.references?.flows ?? [], entry);
  await restoreAutomations(payload.references?.automations ?? [], entry);
}

async function restoreModel(payload: ReferencePayload<Model>, entry: TrashEntry): Promise<void> {
  const current = await loadItem<Model[]>(StorageKey.MODELS, []);
  const restored = new Map(current.map((model) => [model.id, model]));
  restored.set(payload.item.id, payload.item);
  for (const policy of payload.references?.fallbackPolicies ?? []) restored.set(policy.id, policy);
  await saveItem(StorageKey.MODELS, [...restored.values()]);
  await restoreReferenceFlows(payload.references?.flows ?? [], entry);
}

async function restorePackage(payload: ReferencePayload<Record<string, unknown>>): Promise<void> {
  const references = payload.references ?? {};
  for (const flow of references.flows ?? []) {
    const saved = await flowService.saveFlow(flow);
    if (!saved.success) throw new Error(saved.error || 'Could not restore a package agent');
  }

  const models = await loadItem<Model[]>(StorageKey.MODELS, []);
  const byModelId = new Map(models.map((model) => [model.id, model]));
  for (const model of references.models ?? []) byModelId.set(model.id, model);
  await saveItem(StorageKey.MODELS, [...byModelId.values()]);

  const servers = await loadItem<Record<string, unknown>>(StorageKey.MCP_SERVERS, {});
  await saveItem(StorageKey.MCP_SERVERS, { ...servers, ...(references.servers ?? {}) });

  const scheduler = getSchedulerService();
  for (const execution of references.plannedExecutions ?? []) {
    if (await scheduler.get(execution.id)) continue;
    const {
      generationId: _generationId,
      createdAt: _createdAt,
      updatedAt: _updatedAt,
      personaArchived: _personaArchived,
      personaRetired: _personaRetired,
      ...input
    } = execution;
    const result = await scheduler.create(input);
    if (result.error) throw new Error(result.error);
  }

  const packages = await loadItem<Record<string, unknown>>(StorageKey.PACKAGE_INSTALLS, {});
  await saveItem(StorageKey.PACKAGE_INSTALLS, {
    ...packages,
    [String(payload.item.packageName ?? '')]: payload.item,
  });
}

export function restoreDeletedEntity(id: string): Promise<TrashEntry | null> {
  return restoreTrashItem<ReferencePayload<unknown>>(id, async (unknownPayload, entry) => {
    if (!unknownPayload || typeof unknownPayload !== 'object' || !('item' in unknownPayload)) {
      throw new Error('The deleted item cannot be read');
    }
    if (entry.kind === 'flow') return restoreFlow(unknownPayload as ReferencePayload<Flow>, entry);
    if (entry.kind === 'mcp-server') {
      return restoreServer(unknownPayload as ReferencePayload<MCPServerConfig>, entry);
    }
    if (entry.kind === 'model') return restoreModel(unknownPayload as ReferencePayload<Model>, entry);
    if (entry.kind === 'package') {
      return restorePackage(unknownPayload as ReferencePayload<Record<string, unknown>>);
    }
    throw new Error('This kind of deleted item cannot be restored yet');
  });
}
