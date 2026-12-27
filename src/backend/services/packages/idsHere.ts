// In a package, its parts name each other by the ids they had where it was made.
import { mcpService } from '@/backend/services/mcp';
import { appCalled } from '@/backend/services/mcp/appNames';
import type { Flow } from '@/shared/types/flow';
import type { PackagedModelExtras } from '@/shared/types/package/fileFields';
import type { FlujoPackage, PackagedPlannedExecution, PackagedTrigger } from '@/shared/types/package/package';
import { collectAutomationReferences, collectFlowReferences } from '@/shared/types/package/package.serialize';
import { deterministicExecutionId } from './packageFlowIdentity';

/** The apps the agents and automations name that neither the package brings nor this FLUJO has. */
export async function appsNotHere(manifest: FlujoPackage): Promise<string[]> {
  const configs = await mcpService.loadServerConfigs().catch(() => []);
  const here = Array.isArray(configs) ? configs : [];
  const named = [
    ...manifest.flows.flatMap(({ flow, references }) => references?.mcpServerNames ?? collectFlowReferences(flow as Flow).mcpServerNames ?? []),
    ...manifest.plannedExecutions.flatMap((automation) => collectAutomationReferences(automation).mcpServerNames ?? []),
  ];
  return [...new Set(named)].filter((name) => !manifest.mcpServers.some((server) => server.name === name) && !appCalled(here, name));
}

/** The settings beside a model, with the ids the models of the package have here. */
export function extrasHere(extras: PackagedModelExtras | undefined, modelIds: ReadonlyMap<string, string>): PackagedModelExtras {
  if (!extras) return {};
  const { standInId, fallbackPolicy, ...others } = extras;
  const standIn = standInId && modelIds.get(standInId);
  return {
    ...others,
    ...(standIn ? { standInId: standIn } : {}),
    ...(fallbackPolicy ? { fallbackPolicy: { ...fallbackPolicy, modelIds: [...new Set(fallbackPolicy.modelIds.flatMap((id) => modelIds.get(id) ?? []))] } } : {}),
  };
}

/** The automation with the ids its agents, AIs and automations have here. */
export function automationHere(
  automation: PackagedPlannedExecution, { name, plannedExecutions }: FlujoPackage, flowIds: Record<string, string>, modelIds: ReadonlyMap<string, string>,
): PackagedPlannedExecution {
  const checkHere = <Check extends { mode?: string }>(check: Check): Check => {
    const { flowId, modelId } = check as { flowId?: string; modelId?: string };
    return {
      ...check,
      ...(flowId !== undefined ? { flowId: flowIds[flowId] ?? flowId } : {}),
      ...(modelId !== undefined ? { modelId: modelIds.get(modelId) ?? modelId } : {}),
    };
  };
  const triggerHere = (trigger: PackagedTrigger): PackagedTrigger => {
    if (trigger.type === 'mcp-poll') return { ...trigger, evaluate: checkHere(trigger.evaluate) };
    if (trigger.type !== 'flow-event') return trigger;
    const { flowId, executionId } = trigger.source;
    const starter = plannedExecutions.find(({ id }) => id === executionId);
    return {
      ...trigger,
      source: {
        ...trigger.source,
        ...(flowId ? { flowId: flowIds[flowId] ?? flowId } : {}),
        ...(starter ? { executionId: deterministicExecutionId(name, starter.name) } : {}),
      },
    };
  };
  return {
    ...automation,
    flowId: flowIds[automation.flowId] ?? automation.flowId,
    ...(automation.modelId ? { modelId: modelIds.get(automation.modelId) ?? automation.modelId } : {}),
    ...(automation.aiGate ? { aiGate: checkHere(automation.aiGate) } : {}),
    trigger: triggerHere(automation.trigger),
  };
}
