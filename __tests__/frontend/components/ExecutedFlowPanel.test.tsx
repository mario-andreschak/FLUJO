import { act, render, screen, waitFor } from '@testing-library/react';
import ExecutedFlowPanel from '@/frontend/components/Chat/ExecutedFlowPanel';
import { chatService } from '@/frontend/services/chat';
import { flowService } from '@/frontend/services/flow';
import type { Flow } from '@/shared/types/flow';

jest.mock('@xyflow/react', () => {
  const { useState } = jest.requireActual('react');
  const useItems = (initial: unknown[]) => { const [items, setItems] = useState(initial); return [items, setItems, () => undefined]; };
  return {
    ReactFlowProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
    ReactFlow: ({ nodes, nodeTypes, children }: { nodes: { id: string; type: string; style: { outline?: string }; data: { label: string } }[]; nodeTypes: object; children: React.ReactNode }) => (
      <><ul>{nodes.map(node => <li key={node.id} data-done={Boolean(node.style.outline)} data-drawn={node.type in nodeTypes}>{node.data.label}</li>)}</ul>{children}</>
    ),
    useNodesState: useItems,
    useEdgesState: useItems,
  };
});
jest.mock('@/frontend/components/Flow/FlowManager/FlowBuilder/Canvas/stepTypes', () => ({
  nodeTypes: { start: () => null, process: () => null, human: () => null }, edgeTypes: {},
}));
jest.mock('@/frontend/components/Flow/FlowManager/FlowBuilder/Canvas/components/ReadableView', () => ({
  __esModule: true,
  default: function OpenedAt({ focus = 'the whole agent' }: { focus?: string }) {
    const [opened] = jest.requireActual('react').useState(focus);
    return <output data-at={opened} />;
  },
}));
jest.mock('@/frontend/services/chat', () => ({ chatService: { getConversationFlow: jest.fn() } }));
jest.mock('@/frontend/services/flow', () => ({ flowService: { getFlow: jest.fn() } }));

const agent = (id: string, ...steps: string[]) => ({
  id, name: id, edges: [],
  nodes: steps.map(step => ({ id: step, type: step === 'check' ? 'human' : 'process', position: { x: 0, y: 0 }, data: { label: step } })),
}) as unknown as Flow;
const ofChat = jest.mocked(chatService.getConversationFlow);
const saved = jest.mocked(flowService.getFlow);

const panel = (props: Partial<React.ComponentProps<typeof ExecutedFlowPanel>> = {}) => (
  <ExecutedFlowPanel
    conversationId="chat-1"
    flowId="quickchat-chat-1"
    executedNodeIds={['answer']}
    {...props}
  />
);

beforeEach(() => {
  jest.resetAllMocks();
  ofChat.mockResolvedValue(null);
  saved.mockResolvedValue(null);
});

it('shows the steps of a chat started directly with an AI', async () => {
  ofChat.mockResolvedValue(agent('quickchat-chat-1', 'start', 'answer', 'check'));
  const { rerender } = render(panel());
  expect(await screen.findByText('answer')).toHaveAttribute('data-done', 'true');
  expect(screen.getByText('start')).toHaveAttribute('data-done', 'false');
  rerender(panel({ workingNodeId: 'start' }));
  expect(screen.getByText('start')).toHaveAttribute('data-done', 'true');
  expect(screen.getByText('check')).toHaveAttribute('data-drawn', 'true');
  expect(ofChat).toHaveBeenCalledWith('chat-1');
  expect(saved).not.toHaveBeenCalled();
});

it('goes to the step the work came to, also when that is known only after the steps are drawn', async () => {
  ofChat.mockResolvedValue(agent('quickchat-chat-1', 'start', 'answer', 'check'));
  const { rerender } = render(panel({ executedNodeIds: [] }));
  await screen.findByText('answer');
  expect(screen.getByRole('status')).toHaveAttribute('data-at', 'the whole agent');
  rerender(panel({ executedNodeIds: ['answer'] }));
  expect(screen.getByRole('status')).toHaveAttribute('data-at', 'answer');
  rerender(panel({ executedNodeIds: ['answer'], workingNodeId: 'check' }));
  expect(screen.getByRole('status')).toHaveAttribute('data-at', 'check');
});

it('shows the steps of a copied chat before its first message is sent', async () => {
  ofChat.mockImplementation(async id => (id === 'chat-1' ? agent('quickchat-chat-1', 'answer') : null));
  render(panel({ conversationId: 'copy-1' }));
  expect(await screen.findByText('answer')).toBeInTheDocument();
});

it('shows the saved agent of a chat that is not stored yet', async () => {
  saved.mockResolvedValue(agent('agent-1', 'answer'));
  render(panel({ flowId: 'agent-1' }));
  expect(await screen.findByText('answer')).toBeInTheDocument();
});

it('says in plain words that a deleted agent is gone, without its id', async () => {
  render(panel({ flowId: 'agent-1' }));
  expect(await screen.findByText('The agent of this chat no longer exists, so its steps cannot be shown.')).toBeInTheDocument();
  expect(document.body).not.toHaveTextContent('agent-1');
});

it('says so when the chat has no agent yet', async () => {
  render(panel({ flowId: null }));
  expect(await screen.findByText('This chat has no agent yet.')).toBeInTheDocument();
});

it('recovers from a failed read when the run moves on, and keeps the steps when a later read fails', async () => {
  ofChat.mockRejectedValueOnce(new Error('Request failed with status 500'));
  const { rerender } = render(panel({ agentRevision: 'running' }));
  expect(await screen.findByText('Could not load the agent.')).toBeInTheDocument();

  ofChat.mockResolvedValueOnce(agent('quickchat-chat-1', 'answer'));
  rerender(panel({ agentRevision: 'completed' }));
  expect(await screen.findByText('answer')).toBeInTheDocument();

  ofChat.mockRejectedValueOnce(new Error('offline'));
  rerender(panel({ agentRevision: 'running' }));
  expect(screen.getByText('answer')).toBeInTheDocument();
  await waitFor(() => expect(ofChat).toHaveBeenCalledTimes(3));
  await act(async () => undefined);
  expect(screen.getByText('answer')).toBeInTheDocument();
});

it('tries again by itself while the agent could not be loaded', async () => {
  jest.useFakeTimers();
  try {
    ofChat.mockRejectedValueOnce(new Error('offline')).mockRejectedValueOnce(new Error('offline'));
    ofChat.mockResolvedValueOnce(agent('quickchat-chat-1', 'answer'));
    const { rerender } = render(panel());
    expect(await screen.findByText('Could not load the agent.')).toBeInTheDocument();
    await act(async () => { await jest.advanceTimersByTimeAsync(5_000); });
    expect(screen.getByText('Could not load the agent.')).toBeInTheDocument();
    await act(async () => { await jest.advanceTimersByTimeAsync(5_000); });
    expect(screen.getByText('answer')).toBeInTheDocument();
    await act(async () => { await jest.advanceTimersByTimeAsync(20_000); });
    expect(ofChat).toHaveBeenCalledTimes(3);

    ofChat.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(agent('agent-2', 'other step'));
    rerender(panel({ flowId: 'agent-2' }));
    await act(async () => undefined);
    await act(async () => { await jest.advanceTimersByTimeAsync(5_000); });
    expect(screen.getByText('other step')).toBeInTheDocument();
  } finally { jest.useRealTimers(); }
});

it('never shows the agent of the chat that was open before', async () => {
  let answerFirst!: (flow: Flow) => void;
  ofChat.mockReturnValueOnce(new Promise(resolve => { answerFirst = resolve; }));
  ofChat.mockResolvedValueOnce(agent('quickchat-chat-2', 'second'));
  const { rerender } = render(panel());
  rerender(panel({ conversationId: 'chat-2', flowId: 'quickchat-chat-2' }));
  expect(await screen.findByText('second')).toBeInTheDocument();
  await act(async () => answerFirst(agent('quickchat-chat-1', 'first')));
  expect(screen.queryByText('first')).not.toBeInTheDocument();
  expect(screen.getByText('second')).toBeInTheDocument();
});
