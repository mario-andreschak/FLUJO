import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { EventStreamHandlers } from '@/frontend/services/chat';
import { TextDecoder } from 'node:util';

const mockListConversations = jest.fn();
const mockGetConversation = jest.fn();
const mockSubscribeToEvents = jest.fn();
const mockStartCompletion = jest.fn();
const mockDebugStep = jest.fn();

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
      debugContinue: jest.fn(),
      debugStep: (...args: unknown[]) => mockDebugStep(...args),
      getDebugState: jest.fn(async () => null),
      attachDebugger: jest.fn(),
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
jest.mock('@/frontend/components/Chat/ChatMessages', () => ({ __esModule: true, default: () => null }));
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
// The same controls and disabled rules as the real DebuggerCanvas, plus the stop it shows.
jest.mock('@/frontend/components/Chat/DebuggerCanvas', () => ({
  __esModule: true,
  default: ({ onStep, onContinue, onCancel, isLoading, stepPending, debugState }: {
    onStep: () => void; onContinue: () => void; onCancel: () => void; isLoading: boolean; stepPending?: boolean;
    debugState: { debugBoundary?: { label?: string } };
  }) => (
    <div data-testid="debugger-canvas">
      <span data-testid="boundary">{debugState.debugBoundary?.label}</span>
      <button type="button" onClick={onStep} disabled={isLoading || stepPending}>Step next</button>
      <button type="button" onClick={onContinue} disabled={isLoading || stepPending}>Continue</button>
      <button type="button" onClick={onCancel} disabled={isLoading}>Stop</button>
    </div>
  ),
}));
jest.mock('@/frontend/components/Chat/DebuggerPendingPanel', () => ({
  __esModule: true,
  default: ({ mode }: { mode: string }) => (
    <div data-testid="debugger-pending">
      {mode}
      <button type="button" disabled>Step next</button>
      <button type="button" disabled>Continue</button>
    </div>
  ),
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

const CONVERSATION_ID = 'conversation-current';
const question = { id: 'message-user', role: 'user', content: 'What is the receipt phrase?', timestamp: 1 };
const answer = { id: 'message-answer', role: 'assistant', content: 'The receipt phrase is x.', timestamp: 2 };
const completed = {
  id: CONVERSATION_ID,
  title: 'Practice note',
  flowId: 'flow-research',
  createdAt: 1,
  updatedAt: 2,
  lastUserMessageAt: 1,
  status: 'completed',
  messages: [question, answer],
};

const paused = (label: string, updatedAt: number) => ({
  status: 'paused_debug',
  conversation_id: CONVERSATION_ID,
  debugState: {
    flowId: 'flow-research',
    title: 'Practice note',
    updatedAt,
    messages: [...completed.messages, { ...question, id: 'message-user-2', timestamp: 3 }],
    trackingInfo: { nodeExecutionTracker: [] },
    status: 'paused_debug',
    currentNodeId: 'node-process',
    debugBoundary: { label },
  },
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

let seq = 0;
const latestStream = () => mockSubscribeToEvents.mock.calls.at(-1)![1] as EventStreamHandlers;
const emit = (event: Record<string, unknown>) => act(() => latestStream().onEvent({ conversationId: CONVERSATION_ID, seq: ++seq, timestamp: Date.now(), ...event } as never));

const enabledButtons = (name: string) => screen.queryAllByRole('button', { name }).filter((button) => !(button as HTMLButtonElement).disabled);

async function armSendAndPause() {
  const sendReply = deferred<unknown>();
  mockStartCompletion.mockReturnValueOnce(sendReply.promise);
  fireEvent.click(await screen.findByRole('button', { name: 'Debugger' }));
  expect(screen.getByTestId('debugger-pending')).toHaveTextContent('armed');
  fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
  await waitFor(() => expect(mockStartCompletion).toHaveBeenCalledTimes(1));
  await act(async () => sendReply.resolve(paused('before node AI task', 4)));
  expect(screen.getByTestId('boundary')).toHaveTextContent('before node AI task');
  expect(screen.getByRole('button', { name: 'Step next' })).toBeEnabled();
}

async function stepAndHoldTheReply() {
  const stepReply = deferred<unknown>();
  mockDebugStep.mockReturnValueOnce(stepReply.promise);
  fireEvent.click(screen.getByRole('button', { name: 'Step next' }));
  await waitFor(() => expect(mockDebugStep).toHaveBeenCalledTimes(1));
  expect(screen.getByRole('button', { name: 'Step next' })).toBeDisabled();
  return stepReply;
}

// The server sends the live "paused" or "done" event of a Step before it
// answers the Step request itself (#1647). Until that answer lands the panel
// still shows the previous stop, so Step next and Continue must stay off.
describe('debugger controls wait for their own step reply (#1647)', () => {
  beforeEach(() => {
    seq = 0;
    Object.defineProperty(globalThis, 'TextDecoder', { value: TextDecoder, configurable: true });
    Object.defineProperty(HTMLElement.prototype, 'scrollTo', { configurable: true, value: jest.fn() });
    Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: jest.fn() });
    mockListConversations.mockReset().mockResolvedValue([completed]);
    mockGetConversation.mockReset().mockResolvedValue(completed);
    mockSubscribeToEvents.mockReset().mockImplementation((_id: string, handlers: EventStreamHandlers) => {
      queueMicrotask(() => handlers.onOpen?.());
      return { close: jest.fn() };
    });
    mockStartCompletion.mockReset();
    mockDebugStep.mockReset();
  });

  it('keeps Step next and Continue off after the live pause until the step reply brings the new stop', async () => {
    const view = render(<Chat />);
    try {
      await armSendAndPause();
      const stepReply = await stepAndHoldTheReply();

      emit({ type: 'run:paused', reason: 'debug', phase: 'before-tool' });

      expect(screen.getByTestId('boundary')).toHaveTextContent('before node AI task');
      expect(screen.getByRole('button', { name: 'Step next' })).toBeDisabled();
      expect(screen.getByRole('button', { name: 'Continue' })).toBeDisabled();
      expect(screen.getByRole('button', { name: 'Stop' })).toBeEnabled();
      fireEvent.click(screen.getByRole('button', { name: 'Step next' }));
      expect(mockDebugStep).toHaveBeenCalledTimes(1);

      await act(async () => stepReply.resolve(paused('before tool read_file', 5)));

      expect(screen.getByTestId('boundary')).toHaveTextContent('before tool read_file');
      expect(screen.getByRole('button', { name: 'Step next' })).toBeEnabled();
      expect(screen.getByRole('button', { name: 'Continue' })).toBeEnabled();
    } finally { view.unmount(); }
  });

  it('never shows live controls for a run that already finished, and closes when the step reply lands', async () => {
    const view = render(<Chat />);
    try {
      await armSendAndPause();
      const stepReply = await stepAndHoldTheReply();

      mockGetConversation.mockResolvedValue({ ...completed, updatedAt: 9 });
      const fetchesBefore = mockGetConversation.mock.calls.length;
      emit({ type: 'run:done', status: 'completed' });
      await waitFor(() => expect(mockGetConversation.mock.calls.length).toBeGreaterThan(fetchesBefore));

      expect(enabledButtons('Step next')).toHaveLength(0);
      expect(enabledButtons('Continue')).toHaveLength(0);

      await act(async () => stepReply.resolve({ status: 'completed', conversation_id: CONVERSATION_ID, messages: completed.messages, updatedAt: 9 }));

      expect(screen.queryByTestId('debugger-canvas')).not.toBeInTheDocument();
      expect(screen.queryAllByRole('button', { name: 'Step next' })).toHaveLength(0);
    } finally { view.unmount(); }
  });
});
