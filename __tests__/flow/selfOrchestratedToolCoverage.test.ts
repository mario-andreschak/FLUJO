/**
 * #1975: a model that runs its own tool loop (Claude, Codex, Antigravity)
 * stops before it starts when it is offered a tool it has no way to run. So
 * every kind of tool a Process step can offer needs a way to run there: an
 * executor of FLUJO's, or a hand-off name. `wait_tool_call` and
 * `cancel_tool_call` once had none, and every later step of such a chat failed.
 *
 * The rows are the tool builders ProcessNode imports. A new builder fails the
 * first test until it has a row, and its row fails until its tools can run.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import type OpenAI from 'openai';
import { buildSelfOrchestratedToolExecutors } from '@/backend/execution/flow/handlers/selfOrchestratedToolExecutors';
import { isCallerTool } from '@/backend/services/model/adapters/callerTools';
import type { ToolDefinition } from '@/backend/execution/flow/types';
import { buildReadResourceTool, buildRunResourceTools } from '@/backend/execution/flow/handlers/runResourceTools';
import { buildQuestionTool } from '@/backend/execution/flow/handlers/runQuestionTool';
import { buildTodoTool } from '@/backend/execution/flow/handlers/todoTool';
import { buildReportProblemTool } from '@/backend/execution/flow/handlers/reportProblemTool';
import { buildHandBackTools } from '@/backend/execution/flow/handlers/handedBackToolCalls';
import { buildMeetingTools } from '@/backend/execution/flow/handlers/meetingTools';
import { buildListMCPResourcesTool } from '@/backend/execution/flow/handlers/mcpResourceTools';
import { buildSubflowTool } from '@/backend/execution/flow/handlers/subflowToolInvocation';
import { buildDetachedSubflowTool, SUBFLOW_DETACHED_TOOL_PREFIX } from '@/backend/execution/flow/handlers/subflowDetachedInvocation';
import { BEHAVIOR_TOOL_PREFIX, buildBehaviorToolDefinitions } from '@/backend/execution/flow/handlers/behaviorToolInvocation';
import { buildPersonaTools, PERSONA_TOOL_NAMES } from '@/backend/execution/flow/handlers/personaTools';
import { buildSubflowCommunicationTools } from '@/backend/execution/flow/subflowCommunication';
import { buildRegisterToolsTool } from '@/backend/execution/flow/toolLoading/learnedTools';
import { SUBFLOW_TOOL_PREFIX } from '@/shared/utils/handoffNaming';

const builders: Record<string, () => ToolDefinition[]> = {
  buildRunResourceTools: () => buildRunResourceTools([{ role: 'produce', properties: { scope: 'run', runName: 'report' } }] as never),
  buildReadResourceTool: () => [buildReadResourceTool()],
  buildQuestionTool: () => [buildQuestionTool()],
  buildTodoTool: () => [buildTodoTool()],
  buildReportProblemTool: () => [buildReportProblemTool()],
  buildHandBackTools: () => buildHandBackTools(),
  buildMeetingTools: () => buildMeetingTools(),
  buildListMCPResourcesTool: () => [buildListMCPResourcesTool([])],
  buildSubflowTool: () => [buildSubflowTool(`${SUBFLOW_TOOL_PREFIX}worker`, { id: 'worker', label: 'Worker' }, 'Run the worker.', true)],
  buildDetachedSubflowTool: () => [buildDetachedSubflowTool(`${SUBFLOW_DETACHED_TOOL_PREFIX}worker`, { id: 'worker', label: 'Worker' }, 'Start the worker.', true)],
  buildBehaviorToolDefinitions: () => buildBehaviorToolDefinitions({ [`${BEHAVIOR_TOOL_PREFIX}summarize`]: { description: 'Summarize.' } } as never),
  buildPersonaTools: () => buildPersonaTools([...PERSONA_TOOL_NAMES]),
  buildSubflowCommunicationTools: () => buildSubflowCommunicationTools(),
  buildRegisterToolsTool: () => [buildRegisterToolsTool({ callThrough: true })],
};

/** The tool builders ProcessNode imports: `build…Tool`, `build…Tools` and `build…ToolDefinitions`. */
function builderImportsOfProcessNode(): string[] {
  const source = readFileSync(path.join(process.cwd(), 'src/backend/execution/flow/nodes/ProcessNode.ts'), 'utf8');
  const names = [...source.matchAll(/^import\s*(?:type\s*)?\{([^}]*)\}\s*from/gm)]
    .flatMap(match => match[1].split(','))
    .map(name => name.trim().split(/\s+as\s+/)[0].replace(/^type\s+/, ''));
  return [...new Set(names.filter(name => /^build\w*(?:Tool|Tools|ToolDefinitions)$/.test(name)))].sort();
}

const asOffered = (tools: ToolDefinition[]): OpenAI.ChatCompletionFunctionTool[] => tools.map(tool => ({
  type: 'function', function: { name: tool.name, description: tool.description, parameters: tool.inputSchema as Record<string, unknown> },
}));

it('has a row for every tool builder ProcessNode uses', () => {
  expect(builderImportsOfProcessNode()).toEqual(Object.keys(builders).sort());
});

it.each(Object.keys(builders))('%s: every tool it builds runs in a model\'s own tool loop', builder => {
  const tools = asOffered(builders[builder]());
  expect(tools.length).toBeGreaterThan(0);
  const { localToolExecutors } = buildSelfOrchestratedToolExecutors({
    input: {} as never, tools, conversationId: 'conv-coverage', runId: 'run-coverage', nodeId: 'node-coverage',
    toolNameMap: {}, mcpNodes: [], durableContext: {} as never, requestToolApproval: (async () => ({ approved: true })) as never,
  });
  const withoutWay = tools.map(tool => tool.function.name).filter(name => isCallerTool(name, { tools, toolNameMap: {}, localToolExecutors }));
  expect(withoutWay).toEqual([]);
});

it('runs wait_tool_call through the hand-back registry, which answers for a call it does not know', async () => {
  const tools = asOffered(buildHandBackTools());
  const { localToolExecutors } = buildSelfOrchestratedToolExecutors({
    input: {} as never, tools, conversationId: 'conv-hand-back', toolNameMap: {}, mcpNodes: [], durableContext: {} as never,
    requestToolApproval: (async () => ({ approved: true })) as never,
  } as never);
  await expect(localToolExecutors!.wait_tool_call({ toolCallId: 'gone' }, { toolCallId: 'call' })).rejects.toThrow(/No running tool call .*gone/);
});
