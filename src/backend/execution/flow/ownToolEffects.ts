// Which of FLUJO's own tools may simply run again when a run was cut off while one of them worked.
import { isSubflowToolName } from '@/shared/utils/handoffNaming';
import { isHandBackToolName } from './handlers/handedBackToolCalls';
import { isMCPResourceToolName } from './handlers/mcpResourceTools';
import { isMcpSkillToolName } from './handlers/mcpSkillTools';
import { isReportProblemToolName } from './handlers/reportProblemTool';
import { isRunResourceToolName } from './handlers/runResourceTools';
import { isQuestionToolName } from './handlers/runQuestionTool';
import { isTodoToolName } from './handlers/todoTool';
import { isSearchToolsName } from './toolLoading/deferredTools';

const READS_HELPERS = new Set(['subflow_list', 'subflow_wait', 'subflow_task_get']);

/**
 * They only read, write down the same thing again, or go on with the helper they had started. Every
 * other tool of FLUJO starts work, sends something or runs a tool of an app.
 */
export function mayRunOwnToolAgain(name: string): boolean {
  return name === 'handoff' || name.startsWith('handoff_to_') || isSubflowToolName(name) || READS_HELPERS.has(name)
    || isQuestionToolName(name) || isTodoToolName(name) || isHandBackToolName(name) || isMCPResourceToolName(name)
    || isRunResourceToolName(name) || isMcpSkillToolName(name) || isReportProblemToolName(name) || isSearchToolsName(name);
}
