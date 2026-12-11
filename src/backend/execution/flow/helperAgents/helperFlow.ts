import type { Flow } from '@/shared/types/flow';
import type { Model } from '@/shared/types/model';
import { compileFlowSpec, flowToSpec, type FlowSpec, type FlowSpecNode, type FlowSpecServerRef } from '@/utils/shared/flowSpecCompiler';

/**
 * Builds a helper's one-step agent (#1706) the way Quick Chat builds its
 * hidden agent: a FlowSpec compiled by the same compiler, run as a snapshot
 * that travels with the child conversation and is never saved as a flow.
 * Pure data in and out, so the rules (the parent's apps only narrow, the
 * parent's AI is the default) are unit-tested without services.
 */

export interface HelperAppChoice {
  server: string;
  tools?: string[];
}

export interface ParentStep {
  nodeId: string;
  model?: string;
  servers: FlowSpecServerRef[];
}

/** The Process step a helper inherits from: the given one, the current one, or the first. */
export function findParentStep(flow: Flow | undefined, preferredNodeIds: Array<string | undefined>): ParentStep | undefined {
  if (!flow) return undefined;
  const spec = flowToSpec(flow);
  const processes = spec.nodes.filter((node): node is FlowSpecNode & { type: 'process' } => node.type === 'process');
  const chosen = preferredNodeIds
    .map((id) => id && processes.find((node) => node.key === id))
    .find(Boolean) || processes[0];
  if (!chosen) return undefined;
  return { nodeId: chosen.key, model: chosen.model, servers: chosen.servers ?? [] };
}

export type NarrowedApps = { ok: true; servers: FlowSpecServerRef[] } | { ok: false; error: string };

/** A helper may use the parent step's apps or fewer of them, never more. */
export function narrowApps(parent: readonly FlowSpecServerRef[], requested: readonly HelperAppChoice[] | undefined): NarrowedApps {
  if (requested === undefined) return { ok: true, servers: parent.map((server) => ({ ...server, ...(server.tools ? { tools: [...server.tools] } : {}) })) };
  const servers: FlowSpecServerRef[] = [];
  for (const choice of requested) {
    const own = parent.find((server) => server.name === choice?.server);
    if (!own) return { ok: false, error: `The app "${choice?.server}" is not one of this step's apps, so a helper cannot use it.` };
    if (servers.some((server) => server.name === own.name)) continue;
    if (!choice.tools) {
      servers.push({ ...own, ...(own.tools ? { tools: [...own.tools] } : {}) });
      continue;
    }
    const missing = own.tools ? choice.tools.filter((tool) => !own.tools!.includes(tool)) : [];
    if (missing.length) return { ok: false, error: `The tools ${missing.map((tool) => `"${tool}"`).join(', ')} of "${own.name}" are not available in this step.` };
    servers.push({ name: own.name, tools: [...new Set(choice.tools)] });
  }
  return { ok: true, servers };
}

/** Resolve a model the way the compiler does: id, then display name, then name. */
export function resolveHelperModel(ref: string | undefined, models: readonly Model[]): Model | undefined {
  if (!ref) return undefined;
  const byId = models.find((model) => model.id === ref);
  if (byId) return byId;
  const lower = ref.toLowerCase();
  return models.find((model) => model.displayName?.toLowerCase() === lower)
    ?? models.find((model) => model.name?.toLowerCase() === lower);
}

export function helperFlowId(childConversationId: string): string {
  return `helper-${childConversationId}`;
}

export function isHelperFlowId(flowId: string | undefined): boolean {
  return typeof flowId === 'string' && flowId.startsWith('helper-');
}

const HELPER_PROMPT = `You are a helper agent. Another agent started you with one task. Work on it with the tools you have, then reply with the result.
Your reply is handed back to the agent that started you, so make it complete on its own: say what you did, what you found and anything that is still open.`;

function schemaPrompt(outputSchema: Record<string, unknown>): string {
  return `When you are done, reply with only a JSON value that matches this JSON Schema, with no other text around it:\n${JSON.stringify(outputSchema)}`;
}

export interface HelperFlowInput {
  childConversationId: string;
  label?: string;
  model: Model;
  servers: FlowSpecServerRef[];
  serverTools: Record<string, string[]>;
  knownServers: string[];
  models: Model[];
  outputSchema?: Record<string, unknown>;
  enableTodoTool: boolean;
  toolSets?: string[];
  effort?: 'low' | 'medium' | 'high';
}

const EFFORT_HINT: Record<NonNullable<HelperFlowInput['effort']>, string> = {
  low: 'Keep it quick: do only what the task needs and answer briefly.',
  medium: 'Work carefully, but do not go beyond the task.',
  high: 'Take the time the task needs: check your work and look at it from more than one side before you answer.',
};

export type HelperFlowResult = { flow: Flow } | { error: string };

export function buildHelperFlow(input: HelperFlowInput): HelperFlowResult {
  const label = input.label?.trim().slice(0, 80) || 'Helper';
  const spec: FlowSpec = {
    name: label,
    nodes: [
      { key: 'start', type: 'start', label: 'Start' },
      {
        key: 'helper',
        type: 'process',
        label,
        model: input.model.id,
        prompt: [HELPER_PROMPT, input.effort ? EFFORT_HINT[input.effort] : '', input.outputSchema ? schemaPrompt(input.outputSchema) : '']
          .filter(Boolean).join('\n\n'),
        ...(input.servers.length ? { servers: input.servers } : {}),
        ...(input.enableTodoTool ? { enableTodoTool: true } : {}),
      },
      { key: 'finish', type: 'finish', label: 'Finish' },
    ],
    edges: [{ from: 'start', to: 'helper' }, { from: 'helper', to: 'finish' }],
  };
  const compiled = compileFlowSpec(spec, {
    models: input.models,
    servers: input.knownServers.map((name) => ({ name })),
    serverTools: input.serverTools,
  });
  if (!compiled.flow) {
    const reason = compiled.issues.filter((issue) => issue.severity === 'error').map((issue) => issue.message).join(' ');
    return { error: reason || 'Could not build the helper.' };
  }
  compiled.flow.id = helperFlowId(input.childConversationId);
  compiled.flow.name = label;
  if (input.toolSets?.length) {
    const step = compiled.flow.nodes.find((node) => node.type === 'process');
    if (step) step.data.properties = { ...(step.data.properties ?? {}), toolSets: [...new Set(input.toolSets)] };
  }
  return { flow: compiled.flow };
}
