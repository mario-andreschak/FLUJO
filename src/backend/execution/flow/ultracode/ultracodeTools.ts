import { randomUUID } from 'node:crypto';
import type { ToolDefinition } from '../types';
import { registerToolSet, type ToolSetCallContext, type ToolSetOutcome } from '../toolSets';
import { agentCapacityNow, savedAgentCapacitySettings } from '../agentCapacityNow';
import { ultracodeToolSetName, type UltracodeSetting, type WorkflowRunView, type WorkflowSizeGuide } from '@/shared/types/workflow';
import {
  continueWorkflowRun,
  getWorkflowRun,
  listConversationWorkflowRuns,
  pauseWorkflowRun,
  startWorkflowRun,
  stopWorkflowRun,
} from './workflowEngine';
import { parseWorkflowScript } from './workflowScript';

/**
 * The `run_workflow` and `workflow_control` tools (#1706), offered by a
 * Process step whose `ultracode` setting is "when-asked" or "always" (Quick
 * Chat uses "when-asked"). They are a tool set registered by code, so FLUJO's
 * own tool loop and the agent CLIs (Claude subscription, Codex, Antigravity)
 * run them without further wiring.
 */

export const RUN_WORKFLOW_TOOL_NAME = 'run_workflow';
export const WORKFLOW_CONTROL_TOOL_NAME = 'workflow_control';

const SIZE_ADVICE: Record<WorkflowSizeGuide, string> = {
  small: 'Keep workflows small: fewer than 5 helpers.',
  medium: 'Keep workflows medium-sized: fewer than 10 helpers.',
  large: 'Workflows may be large: fewer than 50 helpers.',
  none: '',
};

const WHEN: Record<Exclude<UltracodeSetting, 'off'>, string> = {
  'when-asked': 'Use run_workflow only when the person asks for a workflow or for parallel helpers, or typed "ultracode". Otherwise do the work yourself.',
  always: 'Decide per task: use run_workflow when the work splits into parts that helpers can do at the same time or that benefit from independent checks; do small tasks yourself.',
};

export function workflowSizeGuide(): WorkflowSizeGuide {
  return savedAgentCapacitySettings().workflowSize ?? 'medium';
}

export function buildRunWorkflowTool(mode: Exclude<UltracodeSetting, 'off'>, size: WorkflowSizeGuide = workflowSizeGuide()): ToolDefinition {
  const places = agentCapacityNow().maxHelpers;
  return {
    name: RUN_WORKFLOW_TOOL_NAME,
    description: [
      'Run a workflow: a short JavaScript script that starts helper agents and coordinates them. It answers at once with a run id. '
        + 'The result arrives in this chat as a message when the run ends, so keep working or end your turn; do not wait for it.',
      WHEN[mode],
      'The script is plain JavaScript with top-level await. It starts with a pure literal: '
        + "`export const meta = { name: 'Review the release', description: '…', phases: [{ title: 'Research' }, { title: 'Check' }] };`. "
        + 'Return the final result with `return`.',
      'Functions:',
      '- `await agent(prompt, { label, phase, schema, model, effort, apps, flow, checklist })`: one helper, a fresh agent with this step\'s AI and apps. '
        + 'It resolves to its answer (text, or JSON matching the JSON Schema `schema`), or null when it failed or was stopped. '
        + '`apps` ([{ server, tools }]) can only narrow this step\'s apps, `model` names any connected AI, `effort` is low, medium or high, '
        + '`flow` runs a saved agent, `checklist` gives the helper a to-do list.',
      '- `await parallel([() => agent(…), …])`: runs them together and waits for all; a failed one gives null.',
      '- `await pipeline(items, stage1, stage2, …)`: every item runs through the stages on its own, without waiting for the other items; '
        + 'a stage gets (previous, item, index); a stage that throws gives null for that item.',
      '- `phase(title)` groups the helpers that follow; `log(message)` shows a line on the run card; `args` is the input you pass; '
        + '`budget.total`, `budget.spent()` and `budget.remaining()` count tokens.',
      '- `await tools.<app>.<tool>(args)` and `await callTool(name, args)` call this step\'s apps directly.',
      'The script has no network, files or import. Date.now(), Math.random() and new Date() without arguments are switched off, '
        + 'so a stopped or interrupted run continues exactly where it left off; pass times in args.',
      `Helpers wait for a free place when many run: ${places} work at once on this computer. ${SIZE_ADVICE[size]}`.trim(),
      'Use workflow_control to see a run\'s progress or to pause, continue or stop it.',
    ].join('\n'),
    inputSchema: {
      type: 'object',
      properties: {
        script: { type: 'string', description: 'The workflow script, starting with `export const meta = { … }`.' },
        args: { description: 'Input for the script, available as `args` (plain JSON).' },
        budget: { type: 'number', description: 'Optional token budget the script can read as budget.total.' },
      },
      required: ['script'],
    },
  };
}

export function buildWorkflowControlTool(): ToolDefinition {
  return {
    name: WORKFLOW_CONTROL_TOOL_NAME,
    description: 'See or steer this chat\'s workflows: "list" shows them, "status" shows one run\'s phases and helpers, '
      + '"pause" lets no new helper start, "continue" goes on (also after it was stopped, or after a FLUJO restart), '
      + 'and "stop" stops every helper. Continue or stop only when the person asks for it.',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['list', 'status', 'pause', 'continue', 'stop'] },
        runId: { type: 'string', description: 'The run id run_workflow returned; not needed for "list".' },
      },
      required: ['action'],
    },
  };
}

function compact(run: WorkflowRunView): Record<string, unknown> {
  const states: Record<string, number> = {};
  for (const helper of run.helpers) states[helper.state] = (states[helper.state] ?? 0) + 1;
  return {
    runId: run.runId,
    name: run.name,
    status: run.status,
    ...(run.pauseReason ? { pauseReason: run.pauseReason } : {}),
    phases: run.phases.map((phase) => phase.title),
    enteredPhases: run.enteredPhases,
    helpers: states,
    helperCount: run.helperCount,
    tokens: run.usage.inputTokens + run.usage.outputTokens,
    ...(run.error ? { error: run.error } : {}),
    ...(run.status === 'completed' ? { result: run.result } : {}),
  };
}

async function runWorkflowCall(args: Record<string, unknown>, context: ToolSetCallContext): Promise<ToolSetOutcome> {
  if (typeof args.script !== 'string' || !args.script.trim()) return { success: false, error: 'Give the workflow `script`.' };
  const parsed = parseWorkflowScript(args.script);
  if (!parsed.ok) return { success: false, error: parsed.error };
  // With tool approvals on, the person sees the plan (Run it, Show script, No) before it runs:
  // FLUJO's own loop holds the call for that; agent CLIs ask here. With approvals off
  // (automations, /v1) the gate lets it run without asking.
  if (context.approve && !context.approvalHandledByRun) {
    const { approved, said } = await context.approve({ id: context.toolCallId ?? `call_${randomUUID()}`, name: RUN_WORKFLOW_TOOL_NAME, args });
    if (!approved) return { success: false, error: `The person chose not to run this workflow. ${said ? `They said: ${said}` : 'Do the work another way or ask what they want.'}` };
  }
  const started = await startWorkflowRun({
    conversationId: context.conversationId,
    ...(context.nodeId ? { nodeId: context.nodeId } : {}),
    script: args.script,
    args: args.args,
    budget: typeof args.budget === 'number' ? args.budget : null,
    ...(context.stepTools ? { stepTools: context.stepTools } : {}),
    ...(context.approve ? { approve: context.approve } : {}),
  });
  if (!started.ok) return { success: false, error: started.error };
  return {
    success: true,
    data: {
      runId: started.run.runId,
      name: started.run.name,
      phases: started.run.phases.map((phase) => phase.title),
      status: started.run.status,
      note: 'The workflow runs in the background. Its result arrives in this chat as a message when it ends; keep working or end your turn.',
    },
  };
}

async function controlCall(args: Record<string, unknown>, context: ToolSetCallContext): Promise<ToolSetOutcome> {
  const action = typeof args.action === 'string' ? args.action : '';
  const runId = typeof args.runId === 'string' ? args.runId.trim() : '';
  if (action === 'list') {
    const runs = await listConversationWorkflowRuns(context.conversationId);
    return { success: true, data: { runs: runs.slice(0, 20).map(compact) } };
  }
  if (!runId) return { success: false, error: 'Give the `runId`.' };
  let outcome: { ok: true; run: WorkflowRunView } | { ok: false; error: string };
  if (action === 'status') {
    const run = await getWorkflowRun(runId);
    outcome = run && run.conversationId === context.conversationId ? { ok: true, run } : { ok: false, error: 'There is no such workflow in this chat.' };
  } else if (action === 'pause') outcome = await pauseWorkflowRun(runId, context.conversationId);
  else if (action === 'continue') outcome = await continueWorkflowRun(runId, { conversationId: context.conversationId, stepTools: context.stepTools, approve: context.approve });
  else if (action === 'stop') outcome = await stopWorkflowRun(runId, context.conversationId);
  else outcome = { ok: false, error: 'Use action list, status, pause, continue or stop.' };
  return outcome.ok ? { success: true, data: compact(outcome.run) } : { success: false, error: outcome.error };
}

let registered = false;

/** Register the two sets once per process (src/backend/init.ts). */
export function registerUltracodeToolSets(): void {
  if (registered) return;
  registered = true;
  for (const mode of ['when-asked', 'always'] as const) {
    registerToolSet(ultracodeToolSetName(mode), {
      tools: () => [buildRunWorkflowTool(mode), buildWorkflowControlTool()],
      execute: async (toolName, args, context) => {
        if (toolName === RUN_WORKFLOW_TOOL_NAME) return runWorkflowCall(args, context);
        if (toolName === WORKFLOW_CONTROL_TOOL_NAME) return controlCall(args, context);
        return { success: false, error: `Unknown workflow tool "${toolName}".` };
      },
    });
  }
}
