import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { EventStreamHandlers } from '@/frontend/services/chat';
import { TextDecoder } from 'node:util';
import { translate } from '@/frontend/i18n/core';

// #1451: the reply to an earlier request (here: the Reject answer of the last
// run) can land after the person armed the debugger and sent the next
// question. That reply is about the earlier run and must not close the
// debugger armed for the new one.

const mockListConversations = jest.fn();
const mockGetConversation = jest.fn();
const mockSubscribeToEvents = jest.fn();
const mockStartCompletion = jest.fn();
const mockRespondToToolCall = jest.fn();
const mockAttachDebugger = jest.fn();
const mockDetachDebugger = jest.fn();
const mockDebugContinue = jest.fn();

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
      respondToToolCall: (...args: unknown[]) => mockRespondToToolCall(...args),
      debugContinue: (...args: unknown[]) => mockDebugContinue(...args),
      debugStep: jest.fn(),
      getDebugState: jest.fn(async () => null),
      attachDebugger: (...args: unknown[]) => mockAttachDebugger(...args),
      detachDebugger: (...args: unknown[]) => mockDetachDebugger(...args),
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
  default: ({ pendingToolCalls, onRejectToolCall }: {
    pendingToolCalls?: Array<{ id: string; function: { name: string } }> | null;
    onRejectToolCall?: (id: string) => void;
  }) => (
    <>
      {pendingToolCalls?.map((call) => (
        <button key={call.id} type="button" onClick={() => onRejectToolCall?.(call.id)}>{`Reject ${call.function.name}`}</button>
      ))}
    </>
  ),
}));
jest.mock('@/frontend/components/Chat/ChatInput', () => ({
  __esModule: true,
  default: ({ disabled, debuggerOpen, onToggleDebugger, onSendMessage }: {
    disabled?: boolean;
    debuggerOpen?: boolean;
    onToggleDebugger?: () => void;
    onSendMessage: (content: string) => void;
  }) => (
    <div>
      <button type="button" onClick={onToggleDebugger}>{debuggerOpen ? 'Close the debugger' : 'Debugger'}</button>
      <button type="button" disabled={disabled} onClick={() => onSendMessage('What is the receipt phrase?')}>Send message</button>
    </div>
  ),
}));
jest.mock('@/frontend/components/Chat/DebuggerCanvas', () => ({
  __esModule: true,
  default: ({ onStep }: { onStep: () => void }) => <button type="button" onClick={onStep}>Step next</button>,
}));
jest.mock('@/frontend/components/Chat/DebuggerPendingPanel', () => ({
  __esModule: true,
  default: ({ mode }: { mode: string }) => <div data-testid="debugger-pending">{mode}</div>,
}));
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
import { ChatApiError } from '@/frontend/services/chat';

const CONVERSATION_ID = 'conversation-current';
const question = { id: 'message-user', role: 'user', content: 'What is the receipt phrase?', timestamp: 1 };
const rejectedAnswer = { id: 'message-rejected', role: 'assistant', content: 'I could not read the note.', timestamp: 3 };
const waitingOnTool = {
  id: CONVERSATION_ID,
  title: 'Practice note',
  flowId: 'flow-research',
  createdAt: 1,
  updatedAt: 2,
  lastUserMessageAt: 1,
  status: 'awaiting_tool_approval',
  messages: [question],
  pendingToolCalls: [{ id: 'call-read', type: 'function', function: { name: 'read_file', arguments: '{}' } }],
};
const rejected = { ...waitingOnTool, status: 'completed', updatedAt: 3, messages: [question, rejectedAnswer], pendingToolCalls: undefined };
const lateRejectReply = { status: 'completed', conversation_id: CONVERSATION_ID, messages: rejected.messages, updatedAt: 3 };
const pausedReply = {
  status: 'paused_debug',
  conversation_id: CONVERSATION_ID,
  debugState: {
    flowId: 'flow-research',
    title: 'Practice note',
    updatedAt: 5,
    messages: [...rejected.messages, { ...question, id: 'message-user-2', timestamp: 4 }],
    trackingInfo: { nodeExecutionTracker: [] },
    status: 'paused_debug',
    currentNodeId: 'node-process',
  },
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

const completedNotice = () => screen.queryByText(translate('en', 'chat.page.completed'));

/**
 * Plays the scripted pilot up to the race: Reject the tool call, the live
 * stream says the run is done while the Reject request is still open, then
 * arm the debugger and send the next question. Returns the two open replies.
 */
async function rejectThenArmAndSend() {
  const rejectReply = deferred<unknown>();
  const sendReply = deferred<unknown>();
  mockRespondToToolCall.mockReturnValueOnce(rejectReply.promise);
  mockStartCompletion.mockReturnValueOnce(sendReply.promise);

  fireEvent.click(await screen.findByRole('button', { name: 'Reject read_file' }));
  await waitFor(() => expect(mockRespondToToolCall).toHaveBeenCalledWith(CONVERSATION_ID, 'reject', 'call-read'));

  mockGetConversation.mockResolvedValue(rejected);
  const stream = mockSubscribeToEvents.mock.calls.at(-1)![1] as EventStreamHandlers;
  act(() => stream.onEvent({ type: 'run:done', conversationId: CONVERSATION_ID, status: 'completed', seq: 1, timestamp: 3 }));
  await waitFor(() => expect(completedNotice()).toBeInTheDocument());

  fireEvent.click(screen.getByRole('button', { name: 'Debugger' }));
  expect(screen.getByTestId('debugger-pending')).toHaveTextContent('armed');

  fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
  await waitFor(() => expect(mockStartCompletion).toHaveBeenCalledTimes(1));
  expect(mockStartCompletion.mock.calls[0][0].metadata).toEqual(expect.objectContaining({ flujodebug: 'true' }));
  return { rejectReply, sendReply };
}

function resetMocks() {
  Object.defineProperty(globalThis, 'TextDecoder', { value: TextDecoder, configurable: true });
  Object.defineProperty(HTMLElement.prototype, 'scrollTo', { configurable: true, value: jest.fn() });
  Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: jest.fn() });
  mockSubscribeToEvents.mockReset().mockImplementation((_id: string, handlers: EventStreamHandlers) => {
    queueMicrotask(() => handlers.onOpen?.());
    return { close: jest.fn() };
  });
  mockStartCompletion.mockReset();
  mockRespondToToolCall.mockReset();
  mockAttachDebugger.mockReset().mockResolvedValue(undefined);
  mockDetachDebugger.mockReset().mockResolvedValue({ paused: false });
  mockDebugContinue.mockReset().mockResolvedValue({ status: 'completed', conversation_id: CONVERSATION_ID, messages: [question] });
}

describe('Debugger armed for the next question (#1451)', () => {
  beforeEach(() => {
    resetMocks();
    mockListConversations.mockReset().mockResolvedValue([waitingOnTool]);
    mockGetConversation.mockReset().mockResolvedValue(waitingOnTool);
  });

  it('stays armed when the earlier run’s reply lands after the next question was sent', async () => {
    const view = render(<Chat />);
    try {
      const { rejectReply, sendReply } = await rejectThenArmAndSend();

      await act(async () => rejectReply.resolve(lateRejectReply));
      expect(screen.getByTestId('debugger-pending')).toHaveTextContent('armed');

      await act(async () => sendReply.resolve(pausedReply));
      expect(screen.getByRole('button', { name: 'Step next' })).toBeInTheDocument();
    } finally { view.unmount(); }
  });

  it('keeps the paused debugger open when the earlier run’s reply lands after the pause', async () => {
    const view = render(<Chat />);
    try {
      const { rejectReply, sendReply } = await rejectThenArmAndSend();

      await act(async () => sendReply.resolve(pausedReply));
      expect(screen.getByRole('button', { name: 'Step next' })).toBeInTheDocument();

      await act(async () => rejectReply.resolve(lateRejectReply));
      expect(screen.getByRole('button', { name: 'Step next' })).toBeInTheDocument();
      expect(completedNotice()).not.toBeInTheDocument();
    } finally { view.unmount(); }
  });

  it('still closes the debugger when the run it was armed for ends', async () => {
    const view = render(<Chat />);
    try {
      const { rejectReply, sendReply } = await rejectThenArmAndSend();
      await act(async () => rejectReply.resolve(lateRejectReply));

      await act(async () => sendReply.resolve({ status: 'completed', conversation_id: CONVERSATION_ID, messages: pausedReply.debugState.messages, updatedAt: 6 }));
      expect(screen.queryByTestId('debugger-pending')).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Debugger' })).toBeInTheDocument();
    } finally { view.unmount(); }
  });
});

// #1648: closing the debugger while it is still waiting to attach to a running
// agent must cancel that attach on the server, or the run stops later in a
// debugger nobody has open.
describe('Closing the debugger before it attaches (#1648)', () => {
  const running = { ...waitingOnTool, status: 'running', pendingToolCalls: undefined };

  beforeEach(() => {
    resetMocks();
    mockListConversations.mockReset().mockResolvedValue([running]);
    mockGetConversation.mockReset().mockResolvedValue(running);
  });

  async function attachThenClose() {
    await waitFor(() => expect(document.querySelector('[data-tutorial-chat-status="running"]')).not.toBeNull());
    fireEvent.click(screen.getByRole('button', { name: 'Debugger' }));
    await waitFor(() => expect(mockAttachDebugger).toHaveBeenCalledWith(CONVERSATION_ID));
    expect(screen.getByTestId('debugger-pending')).toHaveTextContent('attaching');
    fireEvent.click(screen.getByRole('button', { name: 'Close the debugger' }));
    await waitFor(() => expect(mockDetachDebugger).toHaveBeenCalledWith(CONVERSATION_ID));
  }

  it('cancels the pending attach and lets the run keep going', async () => {
    const view = render(<Chat />);
    try {
      await attachThenClose();

      expect(screen.queryByTestId('debugger-pending')).not.toBeInTheDocument();
      expect(mockDebugContinue).not.toHaveBeenCalled();
    } finally { view.unmount(); }
  });

  it('resumes the run when the pause landed just before the close', async () => {
    mockDetachDebugger.mockResolvedValue({ paused: true });
    const view = render(<Chat />);
    try {
      await attachThenClose();

      await waitFor(() => expect(mockDebugContinue).toHaveBeenCalledWith(CONVERSATION_ID));
    } finally { view.unmount(); }
  });

  it('shows no error when another tab resumed the run first', async () => {
    const alreadyResumed = new ChatApiError("Cannot continue, conversation status is 'running'", 409, null);
    Object.assign(alreadyResumed, { status: 409 });
    mockDetachDebugger.mockResolvedValue({ paused: true });
    mockDebugContinue.mockRejectedValue(alreadyResumed);
    const view = render(<Chat />);
    try {
      await attachThenClose();

      await waitFor(() => expect(mockDebugContinue).toHaveBeenCalledWith(CONVERSATION_ID));
      await act(async () => undefined);
      expect(screen.queryByText(/Cannot continue/)).not.toBeInTheDocument();
    } finally { view.unmount(); }
  });
});
