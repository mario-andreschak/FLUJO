'use client';

import type {
  McpAssistantResearchEvent,
  McpAssistantResearchResult,
  McpTroubleshootContext,
  McpTroubleshootResult,
} from '@/shared/types/mcp/assistant';
import { readJsonEventStream } from '@/frontend/utils/jsonEventReader';
import { answerOf } from '@/frontend/utils/request';

export async function researchMcpConnection(
  input: { query: string; modelId: string },
  onEvent: (event: McpAssistantResearchEvent) => void | Promise<void>,
  signal?: AbortSignal,
): Promise<McpAssistantResearchResult> {
  const response = await fetch('/api/mcp/assistant', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'research', ...input }),
    signal,
  });
  if (!response.ok) await answerOf(response);
  let result: McpAssistantResearchResult | null = null;
  let streamError: string | null = null;
  await readJsonEventStream<McpAssistantResearchEvent>(response, async (event) => {
    await onEvent(event);
    if (event.type === 'complete') result = event.result;
    if (event.type === 'error') streamError = event.error;
  });
  if (streamError) throw new Error(streamError);
  if (!result) throw new Error('Research ended without a recommendation.');
  return result;
}

export async function troubleshootMcpConnection(context: McpTroubleshootContext): Promise<McpTroubleshootResult> {
  const response = await fetch('/api/mcp/assistant', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'troubleshoot', context }),
  });
  return answerOf(response);
}
