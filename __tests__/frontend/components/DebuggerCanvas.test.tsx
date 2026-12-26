import { render, screen } from '@testing-library/react';
import DebuggerCanvas from '@/frontend/components/Chat/DebuggerCanvas';
import { chatService } from '@/frontend/services/chat';
import { flowService } from '@/frontend/services/flow';
import type { DebuggerStateView } from '@/shared/types/execution/debuggerState';
import type { ExecutionEvent } from '@/shared/types/execution/events';
import type { Flow } from '@/shared/types/flow';

jest.mock('@xyflow/react', () => {
  const { useState } = jest.requireActual('react');
  const useItems = (initial: unknown[]) => { const [items, setItems] = useState(initial); return [items, setItems, () => undefined]; };
  return {
    ReactFlowProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
    ReactFlow: ({ nodes }: { nodes: { id: string; data: { label: string } }[] }) => (
      <ul>{nodes.map(node => <li key={node.id}>{node.data.label}</li>)}</ul>
    ),
    useNodesState: useItems,
    useEdgesState: useItems,
  };
});
jest.mock('@/frontend/components/Flow/FlowManager/FlowBuilder/Canvas/stepTypes', () => ({ nodeTypes: {}, edgeTypes: {} }));
jest.mock('@/frontend/components/Chat/RunResourcesPanel', () => ({ __esModule: true, default: () => null }));
jest.mock('@/frontend/services/chat', () => ({ chatService: { getConversationFlow: jest.fn() } }));
jest.mock('@/frontend/services/flow', () => ({ flowService: { getFlow: jest.fn() } }));

const agent = (id: string, step: string) => ({
  id, name: id, edges: [], nodes: [{ id: step, type: 'process', position: { x: 0, y: 0 }, data: { label: step } }],
}) as unknown as Flow;
const ofChat = jest.mocked(chatService.getConversationFlow);
const saved = jest.mocked(flowService.getFlow);
const childStarted = (fields: object) => [{
  conversationId: 'chat-1', seq: 1, timestamp: 1, type: 'subflow:start', depth: 1, subflowName: 'Child', node: { nodeId: 'call' }, ...fields,
}] as unknown as ExecutionEvent[];

const canvas = (flowId: string, executionEvents?: ExecutionEvent[]) => (
  <DebuggerCanvas
    debugState={{ flowId, title: 'Chat', updatedAt: 1, messages: [], status: 'paused_debug' } as unknown as DebuggerStateView}
    conversationId="chat-1"
    executionEvents={executionEvents}
    onStep={() => undefined}
    onContinue={() => undefined}
    onCancel={() => undefined}
    isLoading={false}
  />
);
const openAndCall = (flowId: string, executionEvents: ExecutionEvent[]) =>
  render(canvas(flowId)).rerender(canvas(flowId, executionEvents));

beforeEach(() => {
  jest.resetAllMocks();
  ofChat.mockResolvedValue(null);
  saved.mockResolvedValue(null);
});

it('draws the agent of a chat started directly with an AI', async () => {
  ofChat.mockResolvedValue(agent('quickchat-chat-1', 'Answer'));
  render(canvas('quickchat-chat-1'));
  expect(await screen.findByText('Answer')).toBeInTheDocument();
  expect(ofChat).toHaveBeenCalledWith('chat-1');
});

it("draws a helper's steps from the copy its own chat uses", async () => {
  ofChat.mockImplementation(async id => (id === 'child-chat' ? agent('child', 'Child step') : agent('quickchat-chat-1', 'Answer')));
  openAndCall('quickchat-chat-1', childStarted({ subflowId: 'child', laneConversationId: 'child-chat' }));
  expect(await screen.findByText('Child step')).toBeInTheDocument();
});

it('draws the saved agent of a helper that has no chat of its own', async () => {
  ofChat.mockResolvedValue(agent('quickchat-chat-1', 'Answer'));
  saved.mockImplementation(async id => (id === 'child' ? agent('child', 'Child step') : null));
  openAndCall('quickchat-chat-1', childStarted({ subflowId: 'child' }));
  expect(await screen.findByText('Child step')).toBeInTheDocument();
});

it('says in plain words that a deleted agent is gone, without its id', async () => {
  render(canvas('agent-1'));
  expect(await screen.findByText('The agent of this chat no longer exists, so its steps cannot be shown.')).toBeInTheDocument();
  expect(document.body).not.toHaveTextContent('agent-1');
});

it('says in plain words before which step the work is held, without anything only FLUJO knows', async () => {
  saved.mockResolvedValue(agent('flow-1', 'Answer'));
  const { container } = render(
    <DebuggerCanvas
      debugState={{
        flowId: 'flow-1', title: 'Chat', updatedAt: 1, messages: [], status: 'paused_debug', currentNodeId: 'Answer',
        debugBoundary: {
          index: 1, operation: 'model', phase: 'after', nextOperation: 'tool', nodeId: 'Answer', timestamp: '2026-12-24T09:00:00.000Z',
          toolCalls: [{ id: 'call-7f3a', type: 'function', function: { name: 'read_file', arguments: '{"path":"src/page.tsx"}' } }],
          stateSnapshot: { messageCount: 1 },
        },
      } as unknown as DebuggerStateView}
      conversationId="chat-1"
      onStep={() => undefined}
      onContinue={() => undefined}
      onCancel={() => undefined}
      isLoading={false}
    />,
  );
  expect(await screen.findAllByText(/: Reading src\/page\.tsx$/)).not.toHaveLength(0);
  expect(container.textContent).not.toMatch(/call-7f3a|2026|B1|[Bb]oundary|tool_calls|flow-1/);
});
