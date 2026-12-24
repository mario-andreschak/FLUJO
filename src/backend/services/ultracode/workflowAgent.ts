import { randomUUID } from 'node:crypto';
import type { Flow } from '@/shared/types/flow';
import { materializeFallbackPolicy } from '@/shared/types/model/fallbackPolicy';
import { compileFlowSpec } from '@/utils/shared/flowSpecCompiler';
import { modelService } from '@/backend/services/model';
import { mcpService } from '@/backend/services/mcp';
import { agentOfChat } from '@/backend/execution/flow/chatSetup/agentOfChat';
import { flowService } from '@/backend/services/flow';
import { findParentStep } from '@/backend/execution/flow/helperAgents/helperFlow';
import { loadConversationState } from '@/backend/execution/flow/loadConversationState';
import type { WorkflowRunRecord } from '@/backend/execution/flow/ultracode/workflowRunLog';

/**
 * "Save as agent" on a workflow card (#1706): a saved agent whose one step
 * runs the stored script with its input as `args`, so the workflow also runs
 * from automations, Waves, `/v1` and over MCP. Its helpers use the step's AI
 * and apps, taken from the chat the workflow ran in.
 */

export type SaveWorkflowAgentResult = { ok: true; flowId: string; name: string } | { ok: false; error: string };

export async function saveWorkflowAsAgent(record: WorkflowRunRecord, name?: string): Promise<SaveWorkflowAgentResult> {
  const parent = await loadConversationState(record.conversationId).catch(() => undefined);
  const parentFlow = parent && (await agentOfChat(parent).catch(() => null) ?? undefined);
  const step = findParentStep(parentFlow, [record.nodeId, parent?.currentNodeId]);
  if (!step?.model) return { ok: false, error: 'The chat this workflow ran in has no AI to give the agent.' };
  const stored = await modelService.loadModels();
  const configs = await mcpService.loadServerConfigs();
  const enabled = Array.isArray(configs) ? configs.filter((config) => !config.disabled).map((config) => config.name) : [];
  const servers = step.servers.filter((server) => enabled.includes(server.name));
  const serverTools: Record<string, string[]> = {};
  for (const server of servers) {
    if (server.tools) serverTools[server.name] = server.tools;
    else {
      const listed = await mcpService.listServerTools(server.name);
      if (!listed.error) serverTools[server.name] = listed.tools.map((tool) => tool.name);
    }
  }
  const agentName = (name?.trim() || record.meta.name).slice(0, 160);
  const compiled = compileFlowSpec({
    name: agentName,
    nodes: [
      { key: 'start', type: 'start', label: 'Start' },
      {
        key: 'workflow', type: 'process', label: record.meta.name.slice(0, 80), model: step.model,
        description: record.meta.description ?? `Runs the workflow "${record.meta.name}" with its input as args.`,
        ...(servers.length ? { servers } : {}),
      },
      { key: 'finish', type: 'finish', label: 'Finish' },
    ],
    edges: [{ from: 'start', to: 'workflow' }, { from: 'workflow', to: 'finish' }],
  }, { models: stored.map((model) => materializeFallbackPolicy(model, stored)), servers: enabled.map((server) => ({ name: server })), serverTools });
  if (!compiled.flow) {
    return { ok: false, error: compiled.issues.filter((issue) => issue.severity === 'error').map((issue) => issue.message).join(' ') || 'Could not build the agent.' };
  }
  const flow: Flow = { ...compiled.flow, id: randomUUID(), name: agentName };
  const node = flow.nodes.find((candidate) => candidate.type === 'process');
  if (node) node.data.properties = { ...(node.data.properties ?? {}), workflowScript: record.script };
  const saved = await flowService.saveFlow(flow);
  if (!saved.success) return { ok: false, error: saved.error ?? 'Could not save the agent.' };
  return { ok: true, flowId: flow.id, name: agentName };
}
