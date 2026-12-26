import { pauseForDebug, type BoundaryDetails } from '@/backend/execution/flow/runDebugPause';
import type { SharedState } from '@/backend/execution/flow/types';
import { chatRunAfter } from '@/shared/chatRun';
import type { ExecutionEvent, RawExecutionEvent } from '@/shared/types/execution/events';

const nodes = [['start', 'start', 'Start'], ['write', 'process', 'Write the notes'], ['check', 'process', 'Check them'], ['ask', 'human', 'Human step'], ['end', 'finish', 'Done']]
  .map(([id, type, label]) => ({ id, type, position: { x: 0, y: 0 }, data: { label, type, properties: {} } }));

async function heldAt(boundary: BoundaryDetails) {
  const told: RawExecutionEvent[] = [];
  const state = {
    conversationId: 'a', messages: [], flowSnapshot: { id: 'f', name: 'Release notes', nodes, edges: [] },
    toolNameMap: { mcp_read_1: { server: 'files', tool: 'read_file' } },
  } as unknown as SharedState;
  await pauseForDebug(state, event => { told.push(event); }, { boundary });
  const paused = told.find(({ type }) => type === 'run:paused');
  return chatRunAfter({ id: 'run-1', startedAt: 0, steps: [] }, paused as ExecutionEvent)?.held;
}

describe('work that is held before each step', () => {
  it('says by its name what comes next', async () => {
    expect(await heldAt({ operation: 'node', phase: 'before', nodeId: 'start' })).toEqual({ does: 'starts' });
    expect(await heldAt({ operation: 'node', phase: 'before', nodeId: 'write' })).toEqual({ does: 'begins', step: 'Write the notes' });
    expect(await heldAt({ operation: 'handoff', phase: 'before', nodeId: 'write', targetNodeId: 'check' })).toEqual({ does: 'begins', step: 'Check them' });
    expect(await heldAt({ operation: 'node', phase: 'after', nodeId: 'check' })).toEqual({ does: 'answered', step: 'Check them' });
    expect(await heldAt({ operation: 'node', phase: 'before', nodeId: 'ask' })).toEqual({ does: 'begins', kind: 'human' });
    expect(await heldAt({ operation: 'node', phase: 'before', nodeId: 'end' })).toEqual({ does: 'ends' });
  });

  it('says which tool is used next and what it gets', async () => {
    const toolCalls = [{ id: 'one', type: 'function' as const, function: { name: 'mcp_read_1', arguments: '{"path":"a.md"}' } }];
    expect(await heldAt({ operation: 'tool', phase: 'before', nodeId: 'write', toolCalls })).toEqual({
      does: 'uses', step: 'Write the notes', call: { tool: 'read_file', app: 'files', arguments: '{"path":"a.md"}' },
    });
    expect(await heldAt({ operation: 'tool', phase: 'after', nodeId: 'write', toolCalls })).toEqual({ does: 'goesOn', step: 'Write the notes' });
  });
});
