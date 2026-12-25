import { writeToAgent } from '../chatMessages';
import { loadConversationState } from '../loadConversationState';
import { resultForChat } from '../stepToolResults';
import { summarizeWorkflowResult, type WorkflowRunRecord } from './workflowRunLog';

/**
 * Hands a finished workflow's result to its chat (#1706) as a "Result from Workflow: …" message. An agent that works
 * reads it at its next step; in a chat that rests the result starts a turn, so the AI answers without being asked.
 */
export async function deliverWorkflowResult(record: WorkflowRunRecord): Promise<void> {
  if (record.deliveredExecution === record.executions) return;
  const { conversationId } = record;
  const result = await resultForChat(
    await loadConversationState(conversationId), conversationId, `workflow-result-${record.runId}`, summarizeWorkflowResult(record));
  const senderConversationId = `workflow-${record.runId}`;
  const senderName = `Workflow: ${record.meta.name}`;
  const status = record.status === 'completed' ? 'finished' : 'failed';
  await writeToAgent(conversationId, {
    id: `workflow-result-${record.runId}-${record.executions}`,
    content: `[Agent result from ${senderName} (${senderConversationId}). Workflow run ${record.runId} ${status}. `
      + `${record.helpersStarted} helper${record.helpersStarted === 1 ? '' : 's'} ran.]\n${result}`,
    agentMessage: { senderConversationId, senderName, recipientConversationId: conversationId, kind: 'completion' },
  });
}
