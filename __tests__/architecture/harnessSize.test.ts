/**
 * FLUJO's own model-facing text only grows with a visible ceiling change (#1701).
 *
 * Every step pays for this text on every request, and on small models each extra line
 * competes with the task. The sizes below are measured from the real builders; the
 * ceilings live in scripts/harness-size.json. Growth fails until the ceiling is raised
 * there in the same pull request, where a reviewer sees it; a shrink fails until
 * `npm run check:harness-size -- --write` lowers the ceiling, so the gain is kept.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { buildFlujoSystemPrompt, type FlujoPromptTool, type FlujoSystemPromptContext } from '@/shared/utils/flujoSystemPrompt';
import { buildTodoTool } from '@/backend/execution/flow/handlers/todoTool';
import { buildQuestionTool } from '@/backend/execution/flow/handlers/runQuestionTool';
import { buildReadResourceTool } from '@/backend/execution/flow/handlers/runResourceTools';
import { buildSubflowCommunicationTools } from '@/backend/execution/flow/subflowCommunication';
import { buildCallToolTool, buildSearchToolsTool } from '@/backend/execution/flow/toolLoading/deferredTools';
import { buildMeetingTools } from '@/backend/execution/flow/handlers/meetingTools';
import { chatGoalTurnText } from '@/backend/services/chatGoals/chatGoalPolicy';
import { GRACEFUL_CAP_SUMMARY_INSTRUCTION, GRACEFUL_CAP_TOOL_RESULT } from '@/backend/execution/flow/handlers/gracefulCap';
import { ASK_FLUJO_SYSTEM_PROMPT } from '@/frontend/components/AskFlujo/askFlujoPrompt';

jest.mock('@/backend/services/flow/index', () => ({ flowService: {} }));

const CEILINGS = path.join(process.cwd(), 'scripts', 'harness-size.json');
const served = (originalName: string): FlujoPromptTool => ({ name: `mcp_${originalName}_x1`, originalName, server: 'flujo' });
const own = (name: string): FlujoPromptTool => ({ name });

/** Every capability at once: the longest FLUJO system part a step can get. */
const EVERYTHING: FlujoSystemPromptContext = {
  tools: [
    ...['handoff_to_writer', 'handoff_to_review', 'handoff_to_finish', 'call_subflow_research', 'start_subflow_research',
      'subflow_task_get', 'subflow_task_cancel', 'subflow_list', 'subflow_send_message', 'subflow_wait', 'question', 'read_resource'].map(own),
    ...['discover_capabilities', 'list_mcp_server_tools', 'call_mcp_tool', 'list_conversations', 'read_conversation',
      'kv_get', 'kv_set', 'list_flows', 'execute_flow', 'create_ticket_for_human'].map(served),
  ],
  handoffs: [
    { name: 'handoff_to_writer', targetType: 'process' },
    { name: 'handoff_to_review', targetType: 'human' },
    { name: 'handoff_to_finish', targetType: 'finish' },
  ],
  startedByAgent: true,
};

const toolText = (tools: Array<{ name: string; description?: string; inputSchema?: unknown }>) =>
  tools.map((tool) => `${tool.name}\n${tool.description ?? ''}\n${JSON.stringify(tool.inputSchema ?? {})}`).join('\n');

function measureHarnessText(): Record<string, number> {
  return {
    systemPromptAllSections: buildFlujoSystemPrompt(EVERYTHING).length,
    ownToolDefinitions: toolText([
      buildTodoTool(), buildQuestionTool(), buildReadResourceTool(), buildCallToolTool(),
      buildSearchToolsTool([], { callThrough: true }), ...buildSubflowCommunicationTools(), ...buildMeetingTools(),
    ]).length,
    chatGoalTurns: (chatGoalTurnText({ text: 'Goal', quietRounds: 0 }, 1) + chatGoalTurnText({ text: 'Goal', quietRounds: 1 }, 2)).length,
    systemPromptLight: buildFlujoSystemPrompt({ ...EVERYTHING, guidance: 'light' }).length,
    chatGoalTurnsLight: (chatGoalTurnText({ text: 'Goal', quietRounds: 0 }, 1, true) + chatGoalTurnText({ text: 'Goal', quietRounds: 1 }, 2, true)).length,
    turnBudgetLanding: (GRACEFUL_CAP_SUMMARY_INSTRUCTION + GRACEFUL_CAP_TOOL_RESULT).length,
    askFlujoSystemPrompt: ASK_FLUJO_SYSTEM_PROMPT.length,
  };
}

it('keeps FLUJO\'s own model-facing text at its recorded ceilings', () => {
  const measured = measureHarnessText();
  const recorded = JSON.parse(readFileSync(CEILINGS, 'utf8')) as { about: string; ceilings: Record<string, number> };
  if (process.env.HARNESS_SIZE_WRITE === '1') {
    const lowered = Object.fromEntries(Object.entries(measured).map(([key, size]) => [key, Math.min(size, recorded.ceilings[key] ?? size)]));
    writeFileSync(CEILINGS, `${JSON.stringify({ ...recorded, ceilings: lowered }, null, 2)}\n`);
    return;
  }
  const problems = Object.entries(measured).flatMap(([key, size]) => {
    const ceiling = recorded.ceilings[key];
    if (ceiling === undefined) return [`${key} has no ceiling: add "${key}": ${size} to scripts/harness-size.json.`];
    if (size > ceiling) return [`${key} grew to ${size} characters (ceiling ${ceiling}). Shorten it, or raise the ceiling in scripts/harness-size.json with the reason in the pull request.`];
    if (size < ceiling) return [`${key} shrank to ${size} characters (ceiling ${ceiling}). Run npm run check:harness-size -- --write to keep the gain.`];
    return [];
  });
  expect(problems).toEqual([]);
});
