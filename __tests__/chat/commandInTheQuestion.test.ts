/** @jest-environment node */
/** A call that goes through a tool of FLUJO is asked about like one of the app itself: with its command, not with the call around it. */
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { persistConversationState } from '@/backend/execution/flow/persistConversationState';
import type { SharedState } from '@/backend/execution/flow/types';
import { openMattersOf } from '@/backend/services/pendingInputs/openMatters';
import { StorageKey } from '@/shared/types/storage';

const command = { command: 'rm -rf old', cwd: 'C:\\shop' };

it.each([
  ['call_mcp_tool', { server: 'bash', tool: 'run', args: command }],
  ['bash__run', command],
])('names the command itself when the AI calls %s', async (name, given) => {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-question-'));
  process.env.FLUJO_DATA_DIR = folder;
  try {
    const id = `asks-${name}`;
    await persistConversationState(`conversations/${id}` as StorageKey, {
      conversationId: id, title: 'Clean up', flowId: 'f', status: 'awaiting_tool_approval', createdAt: 1, updatedAt: 1,
      trackingInfo: { executionId: 'e', startTime: 1, nodeExecutionTracker: [] },
      messages: [],
      pendingToolCalls: [{
        id: 'call-1', type: 'function', function: { name, arguments: JSON.stringify(given) },
        asks: { tool: 'run', app: 'bash', reason: 'delete', about: 'old' },
      }],
    } satisfies Partial<SharedState> as SharedState);
    const { matters } = await openMattersOf(id, async () => new Map());
    expect(matters).toEqual([expect.objectContaining({ kind: 'approval', options: expect.objectContaining({ tool: 'run', app: 'bash' }) })]);
    expect(JSON.parse((matters[0].options as { arguments: string }).arguments)).toEqual(command);
  } finally {
    delete process.env.FLUJO_DATA_DIR;
    await fs.rm(folder, { recursive: true, force: true, maxRetries: 5 });
  }
});
