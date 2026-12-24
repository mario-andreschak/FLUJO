import { act, render, screen, waitFor } from '@testing-library/react';
import type { EventStreamHandlers } from '@/frontend/services/chat';
import { TextDecoder } from 'node:util';

const mockListConversations = jest.fn();
const mockGetConversation = jest.fn();
const mockSubscribeToEvents = jest.fn();
const mockStartCompletion = jest.fn();
const mockKeepAttachments = jest.fn();
const mockGiveBack = jest.fn();
let mockSend: (content: string, attachments: unknown[]) => Promise<void>;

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
      getModelTurns: jest.fn(async () => ({ turns: [] })),
      getModelTurnInspection: jest.fn(),
      subscribeToSidebarEvents: jest.fn(() => ({ close: jest.fn() })),
      subscribeToEvents: (...args: unknown[]) => mockSubscribeToEvents(...args),
      updateConversationFlow: jest.fn(),
      updateConversationApproval: jest.fn(),
      updateConversationTitle: jest.fn(),
      createConversation: jest.fn(),
      updateConversationPersonaTarget: jest.fn(),
      deleteConversation: jest.fn(),
      deleteConversations: jest.fn(),
      cancel: jest.fn(),
      injectMessage: jest.fn(async () => ({ delivered: false })),
      respondToToolCall: jest.fn(),
      keepAttachments: (...args: unknown[]) => mockKeepAttachments(...args),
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
jest.mock('@/frontend/components/Chat/ChatTargetSelector', () => ({ __esModule: true, default: () => null }));
jest.mock('@/frontend/components/Chat/McpAppFrame', () => ({
  MAX_MCP_APP_CONTEXT_BYTES: 1_000_000,
  jsonUtf8ByteLength: () => 0,
}));
jest.mock('@/frontend/components/Chat/ChatHistory', () => ({ __esModule: true, default: () => null }));
jest.mock('@/frontend/components/Chat/ChatMessages', () => ({
  __esModule: true,
  default: ({ messages }: { messages: { id: string; content: string }[] }) => messages.map(message => <p key={message.id} data-testid="message">{message.content}</p>),
}));
jest.mock('@/frontend/components/Chat/ChatInput', () => {
  const React = jest.requireActual<typeof import('react')>('react');
  function ChatInput({ ref, onSendMessage }: { ref: React.Ref<unknown>; onSendMessage: typeof mockSend }) {
    React.useImperativeHandle(ref, () => ({ giveBack: mockGiveBack }));
    mockSend = onSendMessage;
    return null;
  }
  return { __esModule: true, default: ChatInput };
});
jest.mock('@/frontend/components/Chat/DebuggerCanvas', () => ({ __esModule: true, default: () => null }));
jest.mock('@/frontend/components/Chat/DebuggerPendingPanel', () => ({ __esModule: true, default: () => null }));
jest.mock('@/frontend/components/Chat/DevCanvasDock', () => ({ __esModule: true, default: () => null }));
jest.mock('@/frontend/components/Chat/LiveRunIndicator', () => ({ __esModule: true, default: () => null }));
jest.mock('@/frontend/components/Chat/ChatConsultCard', () => ({ __esModule: true, default: () => null }));
jest.mock('@/frontend/components/Chat/TodoDock', () => ({ __esModule: true, default: () => null }));
jest.mock('@/frontend/components/Chat/ConversationStats', () => ({ __esModule: true, default: () => null }));
jest.mock('@/frontend/components/Chat/QuickChatDialog', () => ({ __esModule: true, default: () => null }));
jest.mock('@/frontend/components/Chat/ExecutedFlowPanel', () => ({ __esModule: true, default: () => null }));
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

const conversation = {
  id: 'conversation-current', title: 'Quick chat', flowId: 'flow-research', createdAt: 1, updatedAt: 2, lastUserMessageAt: 1, status: 'completed',
  messages: [{ id: 'message-user', role: 'user', content: 'Hello', timestamp: 1 }],
};
const file = { id: 'a', type: 'document', content: '', originalName: 'plan.blend', stored: [{ uploadId: 'u' }] };
const shown = () => screen.getAllByTestId('message').map(element => element.textContent);

describe('a message whose files FLUJO could not keep', () => {
  beforeEach(() => {
    Object.defineProperty(globalThis, 'TextDecoder', { value: TextDecoder, configurable: true });
    Object.defineProperty(HTMLElement.prototype, 'scrollTo', { configurable: true, value: jest.fn() });
    Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: jest.fn() });
    mockSubscribeToEvents.mockImplementation((_id: string, handlers: EventStreamHandlers) => {
      queueMicrotask(() => handlers.onOpen?.());
      return { close: jest.fn() };
    });
    mockListConversations.mockResolvedValue([conversation]);
    mockGetConversation.mockResolvedValue(conversation);
  });

  it('goes back into the box with its files instead of being sent without them', async () => {
    render(<Chat />);
    await waitFor(() => expect(shown()).toEqual(['Hello']));

    mockKeepAttachments.mockResolvedValue({ kept: false, attachments: [file] });
    await act(async () => { await mockSend('Look at this', [file]); });
    expect(mockGiveBack).toHaveBeenCalledWith('Look at this', [file]);
    expect(mockStartCompletion).not.toHaveBeenCalled();
    expect(shown()).toEqual(['Hello']);
    expect(screen.getByText(/Your message was not sent, because its files could not be saved/)).toBeInTheDocument();
  });

  it('is sent with the addresses of the files once they are kept', async () => {
    render(<Chat />);
    await waitFor(() => expect(shown()).toEqual(['Hello']));
    mockStartCompletion.mockReturnValue(new Promise(() => undefined));
    mockKeepAttachments.mockResolvedValue({
      kept: true, attachments: [{ ...file, note: { code: 'name-only' }, stored: [{ uploadId: 'u', uri: 'flujo://run/conversation-current/u' }] }],
    });
    act(() => { void mockSend('Look at this', [file]); });
    await waitFor(() => expect(mockStartCompletion).toHaveBeenCalled());
    expect(JSON.stringify(mockStartCompletion.mock.calls[0][0])).toContain('flujo://run/conversation-current/u');
  });
});
