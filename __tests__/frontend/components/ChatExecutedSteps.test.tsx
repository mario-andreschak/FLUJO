import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { EventStreamHandlers } from '@/frontend/services/chat';

const mockListConversations = jest.fn();
const mockGetConversation = jest.fn();
const mockSubscribeToEvents = jest.fn();
const mockStartCompletion = jest.fn();
const mockUpdateConversationFlow = jest.fn();
const mockGetConversationFlow = jest.fn();

jest.mock('next/navigation', () => ({
  useRouter: () => ({ push: jest.fn(), replace: jest.fn() }),
}));

jest.mock('@mui/material', () => ({
  ...jest.requireActual('@mui/material'),
  useMediaQuery: () => false,
}));

jest.mock('@/utils/storage', () => {
  const React = jest.requireActual<typeof import('react')>('react');
  const StorageKey = {
    CURRENT_CONVERSATION_ID: 'current-conversation-id',
    LAST_PICKED_FLOW_ID: 'last-picked-flow-id',
  };
  return {
    StorageKey,
    useLocalStorage: (key: string, initialValue: unknown) =>
      React.useState(key === StorageKey.CURRENT_CONVERSATION_ID ? 'conversation-current' : initialValue),
  };
});

jest.mock('@/frontend/services/flow', () => ({
  flowService: {
    loadFlows: jest.fn(async () => [{ id: 'flow-research', name: 'Research Agent', nodes: [], edges: [] }]),
    getFlow: jest.fn(async () => ({ id: 'flow-research', name: 'Research Agent', nodes: [], edges: [] })),
  },
}));

jest.mock('@/frontend/services/chat', () => {
  class ChatApiError extends Error {
    status = 500;
  }
  return {
    ChatApiError,
    chatService: {
      listConversations: (...args: unknown[]) => mockListConversations(...args),
      listConversationPage: async (...args: unknown[]) => {
        const items = await mockListConversations(...args);
        return { items, total: items.length, hasMore: false };
      },
      getConversation: (...args: unknown[]) => mockGetConversation(...args),
      getConversationFlow: (...args: unknown[]) => mockGetConversationFlow(...args),
      getModelTurns: jest.fn(async () => ({ turns: [] })),
      getModelTurnInspection: jest.fn(),
      subscribeToSidebarEvents: jest.fn(() => ({ close: jest.fn() })),
      subscribeToEvents: (...args: unknown[]) => mockSubscribeToEvents(...args),
      updateConversationFlow: (...args: unknown[]) => mockUpdateConversationFlow(...args),
      updateConversationApproval: jest.fn(),
      updateConversationTitle: jest.fn(),
      createConversation: jest.fn(),
      updateConversationPersonaTarget: jest.fn(),
      deleteConversation: jest.fn(),
      deleteConversations: jest.fn(),
      cancel: jest.fn(),
      injectMessage: jest.fn(async () => ({ delivered: false })),
      respondToToolCall: jest.fn(),
      debugContinue: jest.fn(),
      debugStep: jest.fn(),
      getDebugState: jest.fn(async () => null),
      attachDebugger: jest.fn(),
      detachDebugger: jest.fn(),
      setBreakpoints: jest.fn(async () => undefined),
      synthesizeQuickChat: jest.fn(),
      getChatGoal: jest.fn(async () => null),
      getSubflowRecoveryOptions: jest.fn(async () => ({ hasRecoverableFamily: false })),
      setChatGoal: jest.fn(),
      updateChatGoal: jest.fn(),
      clearChatGoal: jest.fn(),
    },
  };
});

jest.mock('openai', () => {
  class OpenAIError extends Error {}
  class APIError extends OpenAIError {}
  class OpenAI {
    chat = { completions: { create: mockStartCompletion } };
  }
  return { __esModule: true, default: OpenAI, OpenAIError, APIError };
});

jest.mock('@/frontend/components/Chat/FlowSelector', () => ({ __esModule: true, default: () => null }));
jest.mock('@/frontend/components/Chat/ChatTargetSelector', () => ({
  __esModule: true,
  default: ({ onSelectFlow }: { onSelectFlow: (id: string) => void }) => (
    <button type="button" onClick={() => onSelectFlow('flow-writing')}>Choose Writing Agent</button>
  ),
}));
jest.mock('@/frontend/components/Chat/McpAppFrame', () => ({
  MAX_MCP_APP_CONTEXT_BYTES: 1_000_000,
  jsonUtf8ByteLength: () => 0,
}));
jest.mock('@/frontend/components/Chat/ChatConsultCard', () => ({ __esModule: true, default: () => null }));
jest.mock('@/frontend/components/Chat/ChatHistory', () => ({ __esModule: true, default: () => null }));
jest.mock('@/frontend/components/Chat/ChatMessages', () => ({ __esModule: true, default: () => null }));
jest.mock('@/frontend/components/Chat/ChatInput', () => ({
  __esModule: true,
  default: ({ onSendMessage, disabled }: { onSendMessage: (content: string) => void; disabled: boolean }) => (
    <button type="button" disabled={disabled} onClick={() => onSendMessage('Next question')}>Send message</button>
  ),
}));
jest.mock('@/frontend/components/Chat/DebuggerCanvas', () => ({ __esModule: true, default: () => null }));
jest.mock('@/frontend/components/Chat/DebuggerPendingPanel', () => ({ __esModule: true, default: () => null }));
jest.mock('@/frontend/components/Chat/DevCanvasDock', () => ({ __esModule: true, default: () => null }));
jest.mock('@/frontend/components/Chat/LiveRunIndicator', () => ({ __esModule: true, default: () => null }));
jest.mock('@/frontend/components/Chat/TodoDock', () => ({ __esModule: true, default: () => null }));
jest.mock('@/frontend/components/Chat/ConversationStats', () => ({ __esModule: true, default: () => null }));
jest.mock('@/frontend/components/Chat/QuickChatDialog', () => ({ __esModule: true, default: () => null }));
jest.mock('@xyflow/react', () => {
  const { useState } = jest.requireActual<typeof import('react')>('react');
  const useItems = (initial: unknown[]) => { const [items, setItems] = useState(initial); return [items, setItems, () => undefined]; };
  return {
    ReactFlowProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
    ReactFlow: ({ nodes }: { nodes: { id: string; data: { label: string } }[] }) => (
      <ul aria-label="Steps">{nodes.map(node => <li key={node.id}>{node.data.label}</li>)}</ul>
    ),
    Position: { Top: 'top', Bottom: 'bottom' },
    useNodesState: useItems,
    useEdgesState: useItems,
  };
});
jest.mock('@/frontend/components/Flow/FlowManager/FlowBuilder/Canvas/stepTypes', () => ({ nodeTypes: {}, edgeTypes: {} }));
jest.mock('@/frontend/components/shared/Spinner', () => ({ __esModule: true, default: () => null }));
jest.mock('@/utils/logger', () => ({
  createLogger: () => ({ debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn(), verbose: jest.fn() }),
}));
jest.mock('@/frontend/contexts/AskFlujoContext', () => ({
  useAskFlujo: () => ({
    open: false,
    openDock: jest.fn(),
    closeDock: jest.fn(),
    toggleDock: jest.fn(),
    getPageContext: jest.fn(),
    applyPageAction: jest.fn(),
    registerPage: jest.fn(() => jest.fn()),
  }),
  useAskFlujoPage: jest.fn(() => null),
}));

import Chat from '@/frontend/components/Chat';

const chat = {
  id: 'conversation-current',
  title: 'Draft a launch',
  flowId: 'flow-research',
  createdAt: 1,
  updatedAt: 2,
  lastUserMessageAt: 2,
  status: 'completed',
  messages: [{ id: 'message-user', role: 'user', content: 'Help me plan it', timestamp: 1 }],
};
const agent = (id: string, step: string) => ({
  id, name: id, edges: [], nodes: [{ id: step, type: 'process', position: { x: 0, y: 0 }, data: { label: step } }],
});
const shownSteps = () => screen.queryAllByRole('listitem').map(step => step.textContent);

beforeEach(() => {
  jest.clearAllMocks();
  Object.defineProperty(HTMLElement.prototype, 'scrollTo', { configurable: true, value: jest.fn() });
  window.localStorage.setItem('flujo-workflow-panel-visible', '1');
  mockListConversations.mockResolvedValue([chat]);
  mockGetConversation.mockResolvedValue(chat);
  mockSubscribeToEvents.mockImplementation((_id: string, handlers: EventStreamHandlers) => {
    queueMicrotask(() => handlers.onOpen?.());
    return { close: jest.fn() };
  });
  mockStartCompletion.mockReturnValue(new Promise(() => undefined));
});
afterEach(() => { window.localStorage.clear(); });

it('shows the steps of the agent a chat was switched to once the server has saved it', async () => {
  let stored = agent('flow-research', 'research');
  let save!: () => void;
  mockGetConversationFlow.mockImplementation(async () => stored);
  mockUpdateConversationFlow.mockImplementation(() => new Promise(resolve => {
    save = () => { stored = agent('flow-writing', 'write'); resolve({ ...chat, flowId: 'flow-writing', updatedAt: 3 }); };
  }));
  render(<Chat />);
  await waitFor(() => expect(shownSteps()).toEqual(['research']));

  fireEvent.click(screen.getByRole('button', { name: 'Choose Writing Agent' }));
  fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Switch agent' }));
  await waitFor(() => expect(mockUpdateConversationFlow).toHaveBeenCalledWith('conversation-current', 'flow-writing'));
  await act(async () => undefined);
  await act(async () => save());

  await waitFor(() => expect(shownSteps()).toEqual(['write']));
});

it('shows the steps of an edited agent as soon as it runs again', async () => {
  let running = false;
  mockGetConversationFlow.mockImplementation(async () => agent('flow-research', running ? 'new step' : 'old step'));
  render(<Chat />);
  await waitFor(() => expect(shownSteps()).toEqual(['old step']));

  fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
  await waitFor(() => expect(mockStartCompletion).toHaveBeenCalledTimes(1));
  await act(async () => undefined);
  expect(shownSteps()).toEqual(['old step']);

  running = true;
  const stream = mockSubscribeToEvents.mock.calls.at(-1)![1] as EventStreamHandlers;
  await act(async () => stream.onEvent({
    type: 'run:start', conversationId: chat.id, seq: 1, timestamp: 3, flowId: 'flow-research',
  } as Parameters<EventStreamHandlers['onEvent']>[0]));

  await waitFor(() => expect(shownSteps()).toEqual(['new step']));
});
