import { randomUUID } from 'node:crypto';
import type { FlujoChatMessage } from '@/shared/types/chat';
import { getConversationStates } from '../conversationStateRegistry';
import { isCancelledByAncestry } from '../cancellation';
import type { ProcessNodeExecResult, ProcessNodePrepResult } from '../types';
import { getWorkflowRun, startWorkflowRun, stopWorkflowRun, waitForWorkflowRun } from './workflowEngine';

/**
 * A saved agent made with "Save as agent" (#1706): its step carries the
 * workflow script (`workflowScript`) and runs it with the newest user message
 * as `args`, then answers with the script's result. It therefore works
 * wherever a saved agent works: chats, automations, Waves, `/v1` and MCP.
 */

function newestUserText(messages: readonly FlujoChatMessage[]): string {
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index];
    if (message.role !== 'user') continue;
    if (typeof message.content === 'string') return message.content;
    if (Array.isArray(message.content)) {
      return message.content.map((part) => (part && typeof part === 'object' && 'text' in part ? String(part.text ?? '') : '')).join(' ');
    }
  }
  return '';
}

export async function runWorkflowStep(prep: ProcessNodePrepResult, script: string): Promise<ProcessNodeExecResult> {
  const conversationId = prep.conversationId;
  if (!conversationId) return { success: false, error: 'A workflow step needs a conversation.' };
  const started = await startWorkflowRun({ conversationId, nodeId: prep.nodeId, script, args: newestUserText(prep.messages), deliver: false });
  if (!started.ok) return { success: false, error: started.error };
  const { runId } = started.run;
  // Stop the workflow with the run that waits for it.
  const watch = setInterval(() => {
    if (getConversationStates().get(conversationId)?.isCancelled || isCancelledByAncestry(conversationId, getConversationStates())) {
      void stopWorkflowRun(runId, conversationId);
    }
  }, 1_000);
  watch.unref?.();
  try {
    await waitForWorkflowRun(runId);
  } finally {
    clearInterval(watch);
  }
  const run = await getWorkflowRun(runId);
  const ok = run?.status === 'completed';
  const value = run?.result;
  const content = ok
    ? (typeof value === 'string' ? value : JSON.stringify(value ?? null, null, 2))
    : `The workflow "${run?.name ?? 'workflow'}" ${run?.status ?? 'stopped'}${run?.error ? `: ${run.error}` : '.'}`;
  const message: FlujoChatMessage = { id: randomUUID(), role: 'assistant', content, timestamp: Date.now(), ...(prep.nodeId ? { processNodeId: prep.nodeId } : {}) };
  return ok
    ? { success: true, content, messages: [message], usedToolFreeFallback: true }
    : { success: false, error: content };
}
