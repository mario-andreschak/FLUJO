import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { installChangeStream } from '../../helpers/changeStream';
import type { EventStreamHandlers } from '@/frontend/services/chat';
import type { ExecutionStreamControl } from '@/shared/types/execution/streamControl';
import { TextDecoder } from 'node:util';

// A page that joined a long run can lose the run's "done" event: the stream is
// reset in the final burst of messages, or the browser gives up reconnecting.
// The server already says the run is over, yet the page kept its spinner (and
// held back queued messages) until a reload.

const mockListConversations = jest.fn();
const mockGetConversation = jest.fn();
const mockSubscribeToEvents = jest.fn();
const mockStartCompletion = jest.fn();
const mockRespond = jest.fn();
const mockRename = jest.fn();
const mockReplace = jest.fn();

jest.mock('next/navigation', () => ({
  useRouter: () => ({ push: jest.fn(), replace: mockReplace }),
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
      subscribeToEvents: (...args: unknown[]) => mockSubscribeToEvents(...args),
      updateConversationFlow: jest.fn(),
      updateConversationApproval: jest.fn(),
      updateConversationTitle: (...args: unknown[]) => mockRename(...args),
      createConversation: jest.fn(),
      updateConversationPersonaTarget: jest.fn(),
      deleteConversation: jest.fn(),
      deleteConversations: jest.fn(),
      cancel: jest.fn(),
      injectMessage: jest.fn(async () => ({ delivered: false })),
      respondToToolCall: (...args: unknown[]) => mockRespond(...args),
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
jest.mock('@/frontend/components/Chat/ChatMessages', () => {
  const React = jest.requireActual<typeof import('react')>('react');
  function ChatMessages({ messages, onLoadEarlierMessages, pendingToolCalls, onApproveToolCall, pendingQuestion, onAnswerQuestion }: {
    messages: { id: string; content: string }[]; onLoadEarlierMessages: () => void;
    pendingToolCalls?: { id: string }[] | null; onApproveToolCall: (id: string) => void;
    pendingQuestion?: { questionId: string } | null; onAnswerQuestion: (id: string, answers: string[][]) => void;
  }) {
    const [open, setOpen] = React.useState(false);
    return (
      <>
        <button type="button" onClick={onLoadEarlierMessages}>Load full history</button>
        <button type="button" aria-pressed={open} onClick={() => setOpen(true)}>Tool details</button>
        {messages.map(message => <p key={message.id} data-testid="message">{message.content}</p>)}
        {pendingToolCalls?.map(({ id }) => <button type="button" key={id} onClick={() => onApproveToolCall(id)}>Approve {id}</button>)}
        {pendingQuestion && <button type="button" onClick={() => onAnswerQuestion(pendingQuestion.questionId, [['Blue']])}>Answer {pendingQuestion.questionId}</button>}
      </>
    );
  }
  return { __esModule: true, default: ChatMessages };
});
jest.mock('@/frontend/components/Chat/ChatInput', () => ({
  __esModule: true,
  default: ({ onSendMessage, disabled }: { onSendMessage: (content: string) => void; disabled: boolean }) => (
    <button type="button" disabled={disabled} onClick={() => onSendMessage('Next question')}>Send message</button>
  ),
}));
jest.mock('@/frontend/components/Chat/DebuggerCanvas', () => ({ __esModule: true, default: () => null }));
jest.mock('@/frontend/components/Chat/DebuggerPendingPanel', () => ({ __esModule: true, default: () => null }));
jest.mock('@/frontend/components/Chat/DevCanvasDock', () => ({ __esModule: true, default: () => null }));
jest.mock('@/frontend/components/Chat/LiveRunIndicator', () => ({
  __esModule: true,
  default: ({ awaitingApproval }: { awaitingApproval?: boolean }) => <output aria-label="Run">{awaitingApproval ? 'waits for you' : 'works'}</output>,
}));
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
import { ENCRYPTION_UNLOCKED_EVENT } from '@/frontend/utils/encryptionLock';

const CONVERSATION_ID = 'conversation-current';
const question = { id: 'message-user', role: 'user', content: 'Set up the subscriptions', timestamp: 1 };
const answer = { id: 'message-answer', role: 'assistant', content: 'Pushed. The PR now says Fixes #1740.', timestamp: 3 };
const running = {
  id: CONVERSATION_ID,
  title: 'Quick chat',
  flowId: 'flow-research',
  createdAt: 1,
  updatedAt: 2,
  lastUserMessageAt: 1,
  status: 'running',
  messages: [question],
};
const finished = { ...running, status: 'completed', updatedAt: 3, messages: [question, answer] };
const resetAfterEnd: ExecutionStreamControl = { version: 1, reason: 'slow-consumer', recovery: 'reload-snapshot', nextSeq: 21256 };

const chatStatus = () => document.querySelector('[data-tutorial-chat-status]')?.getAttribute('data-tutorial-chat-status');
const latestStream = () => mockSubscribeToEvents.mock.calls.at(-1)![1] as EventStreamHandlers;
const serverReports = (conversation: typeof running | typeof finished) => {
  mockListConversations.mockResolvedValue([conversation]);
  mockGetConversation.mockResolvedValue(conversation);
};
const waitSeconds = async (seconds: number) => {
  for (let second = 0; second < seconds; second++) {
    await act(async () => { await jest.advanceTimersByTimeAsync(1000); });
  }
};

async function joinRunningChat() {
  const view = render(<Chat />);
  await waitFor(() => expect(mockSubscribeToEvents).toHaveBeenCalledWith(
    CONVERSATION_ID, expect.anything(), 0, { activityOnly: true },
  ));
  expect(chatStatus()).toBe('running');
  act(() => latestStream().onEvent({
    type: 'node:enter', conversationId: CONVERSATION_ID, seq: 7, timestamp: 2,
    node: { nodeId: 'node-chat', nodeName: 'Chat' },
  } as Parameters<EventStreamHandlers['onEvent']>[0]));
  return view;
}

describe('a run whose end this page never heard about', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    Object.defineProperty(globalThis, 'TextDecoder', { value: TextDecoder, configurable: true });
    Object.defineProperty(HTMLElement.prototype, 'scrollTo', { configurable: true, value: jest.fn() });
    Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: jest.fn() });
    mockSubscribeToEvents.mockReset().mockImplementation((_id: string, handlers: EventStreamHandlers) => {
      queueMicrotask(() => handlers.onOpen?.());
      return { close: jest.fn() };
    });
    mockStartCompletion.mockReset();
    mockListConversations.mockReset();
    mockGetConversation.mockReset();
    serverReports(running);
  });
  afterEach(() => { jest.useRealTimers(); });

  it('stops showing the run once the server says it finished and the stream stays quiet', async () => {
    const changes = installChangeStream();
    const view = await joinRunningChat();
    try {
      serverReports(finished);
      changes.changed('chats');
      await waitSeconds(45);

      expect(chatStatus()).toBe('completed');
    } finally { view.unmount(); }
  });

  it('keeps its address in the browser, but never takes it back after the person went back to another page', async () => {
    const changes = installChangeStream();
    window.history.replaceState(null, '', '/chat');
    const view = await joinRunningChat();
    try {
      expect(mockReplace).toHaveBeenLastCalledWith(`/chat?conversation=${CONVERSATION_ID}`);
      window.history.replaceState(null, '', '/personas/alex');
      mockReplace.mockClear();
      serverReports(finished);
      changes.changed('chats');
      await waitSeconds(45);

      expect(chatStatus()).toBe('completed');
      expect(mockReplace).not.toHaveBeenCalled();
    } finally {
      view.unmount();
      window.history.replaceState(null, '', '/');
    }
  });

  it('shows the chats at once after the password, without the old error', async () => {
    installChangeStream();
    mockListConversations.mockRejectedValue(new Error('locked'));
    const view = render(<Chat />);
    try {
      await waitSeconds(120);
      expect(screen.getByText('Could not load conversation history.')).toBeInTheDocument();

      serverReports(finished);
      act(() => { window.dispatchEvent(new CustomEvent(ENCRYPTION_UNLOCKED_EVENT)); });
      await waitSeconds(1);
      expect(screen.queryByText('Could not load conversation history.')).toBeNull();
    } finally { view.unmount(); }
  });

  it('lets go at once when a stream reset arrives after the run ended', async () => {
    const view = await joinRunningChat();
    try {
      serverReports(finished);
      await act(async () => latestStream().onReset?.(resetAfterEnd));
      await waitFor(() => expect(chatStatus()).toBe('completed'));

      await waitSeconds(5);
      expect(mockSubscribeToEvents).toHaveBeenCalledTimes(1);
    } finally { view.unmount(); }
  });

  it('reopens a stream the browser gave up on while the run goes on', async () => {
    const view = await joinRunningChat();
    try {
      await act(async () => latestStream().onClosed?.());
      await waitSeconds(5);

      expect(mockSubscribeToEvents).toHaveBeenLastCalledWith(CONVERSATION_ID, expect.anything(), 8, { activityOnly: true });
      expect(chatStatus()).toBe('running');
    } finally { view.unmount(); }
  });

  it('goes back to finished after the person answered what a team asked in a finished chat (#1965)', async () => {
    const asking = (...ids: string[]) => ({ ...finished, pendingInputs: { questions: [], elicitations: [], nextSeq: 9, ...(ids.length ? { toolCalls: ids.map((id) => ({ id })) } : {}) } });
    serverReports(asking('tests-1'));
    mockRespond.mockImplementation(async () => {
      serverReports(asking());
      return { status: 'running', conversation_id: CONVERSATION_ID, chat_status: 'completed' };
    });
    const view = render(<Chat />);
    try {
      fireEvent.click(await screen.findByRole('button', { name: 'Approve tests-1' }));
      await waitFor(() => expect(mockRespond).toHaveBeenCalledTimes(1));
      await waitFor(() => expect(chatStatus()).toBe('completed'));
      await waitSeconds(5);
      expect(chatStatus()).toBe('completed');
      expect(screen.queryByRole('button', { name: /Approve/ })).toBeNull();
    } finally { view.unmount(); }
  });

  it('keeps a just-sent run live while the server has not started it yet', async () => {
    serverReports(finished);
    mockStartCompletion.mockReturnValue(new Promise(() => undefined));
    const view = render(<Chat />);
    try {
      await waitFor(() => expect(chatStatus()).toBe('completed'));
      fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
      await waitFor(() => expect(mockStartCompletion).toHaveBeenCalledTimes(1));

      await waitSeconds(45);
      expect(chatStatus()).toBe('running');
    } finally { view.unmount(); }
  });

  it('shows the approval of a run that began with a message sent while the last one ended', async () => {
    const changes = installChangeStream();
    serverReports(finished);
    const view = render(<Chat />);
    try {
      await waitFor(() => expect(chatStatus()).toBe('completed'));
      serverReports({ ...finished, status: 'awaiting_tool_approval', pendingToolCalls: [{ id: 'read-1' }] } as never);
      changes.changed('chats');
      await waitSeconds(10);
      expect(chatStatus()).toBe('awaiting_tool_approval');
      expect(screen.getByRole('button', { name: 'Approve read-1' })).toBeInTheDocument();
    } finally { view.unmount(); }
  });

  it('waits for the server before it asks again what a chat waits for', async () => {
    const changes = installChangeStream();
    serverReports(finished);
    const view = render(<Chat />);
    try {
      await waitFor(() => expect(chatStatus()).toBe('completed'));
      const waiting = { ...finished, status: 'awaiting_tool_approval', pendingToolCalls: [{ id: 'read-1' }] };
      serverReports({ ...waiting, pendingToolCalls: [] } as never);
      changes.changed('chats');
      await waitSeconds(10);
      expect(chatStatus()).toBe('awaiting_tool_approval');
      let answer!: (value: unknown) => void;
      mockGetConversation.mockReset().mockImplementation(() => new Promise(resolve => { answer = resolve; }));
      await waitSeconds(30);
      expect(mockGetConversation).toHaveBeenCalledTimes(1);
      await act(async () => { answer({ ...waiting, pendingToolCalls: [] }); });
      await waitSeconds(4);
      expect(mockGetConversation).toHaveBeenCalledTimes(2);
      await act(async () => { answer(waiting); });
      expect(screen.getByRole('button', { name: 'Approve read-1' })).toBeInTheDocument();
    } finally { view.unmount(); }
  });

  it('shows the name the AI gave the chat meanwhile, and leaving the open name field unchanged does not undo it', async () => {
    const changes = installChangeStream();
    serverReports(finished);
    const view = render(<Chat />);
    try {
      fireEvent.click(await screen.findByRole('button', { name: 'Rename conversation' }));
      mockListConversations.mockResolvedValue([{ ...finished, title: 'Pull request texts' }]);
      changes.changed('chats');
      await waitSeconds(5);
      fireEvent.blur(screen.getByRole('textbox', { name: 'Conversation title' }));

      expect(screen.getByText('Pull request texts')).toBeInTheDocument();
      expect(mockRename).not.toHaveBeenCalled();
    } finally { view.unmount(); }
  });
});

it('says that a running chat waits for the person as long as its question is open', async () => {
  serverReports({ ...running, pendingInputs: { questions: [{ questionId: 'question-1', questions: [] }], elicitations: [], nextSeq: 5 } } as never);
  const view = render(<Chat />);
  try {
    expect(await screen.findByRole('button', { name: 'Answer question-1' })).toBeInTheDocument();
    expect(screen.getByLabelText('Run')).toHaveTextContent('waits for you');
    await act(async () => latestStream().onEvent({
      type: 'run:question_resolved', conversationId: CONVERSATION_ID, seq: 9, timestamp: 4, questionId: 'question-1', action: 'answer',
    } as Parameters<EventStreamHandlers['onEvent']>[0]));
    expect(screen.getByLabelText('Run')).toHaveTextContent('works');
  } finally { view.unmount(); }
});

describe('a chat whose run ended while it waited for the person', () => {
  const waiting = (...ids: string[]) => ({
    ...running, status: 'awaiting_tool_approval',
    pendingInputs: { questions: ids.map((questionId) => ({ questionId, questions: [] })), elicitations: [], nextSeq: 9 },
  });
  const send = jest.fn();
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    Object.defineProperty(HTMLElement.prototype, 'scrollTo', { configurable: true, value: jest.fn() });
    Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: jest.fn() });
    mockSubscribeToEvents.mockReset().mockImplementation((_id: string, handlers: EventStreamHandlers) => {
      queueMicrotask(() => handlers.onOpen?.());
      return { close: jest.fn() };
    });
    send.mockReset();
    globalThis.fetch = jest.fn(async (url, init) => {
      if (!String(url).includes('/respond')) throw new Error('Nothing answers here.');
      return send(url, init);
    });
  });
  afterEach(() => { globalThis.fetch = originalFetch; });

  it('follows the run that goes on with the answer, from before the answer is sent', async () => {
    serverReports(waiting('question-1') as never);
    send.mockImplementation(async () => {
      expect(mockSubscribeToEvents).toHaveBeenCalledTimes(1);
      serverReports({ ...finished, status: 'running' });
      return { ok: true, json: async () => ({ status: 'running', conversation_id: CONVERSATION_ID }) };
    });
    const view = render(<Chat />);
    try {
      fireEvent.click(await screen.findByRole('button', { name: 'Answer question-1' }));
      await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
      expect(JSON.parse(send.mock.calls[0][1].body)).toEqual({ action: 'question-answer', questionId: 'question-1', answers: [['Blue']] });
      expect(chatStatus()).toBe('running');

      serverReports(finished);
      await act(async () => latestStream().onEvent({
        type: 'run:done', conversationId: CONVERSATION_ID, seq: 12, timestamp: 4, status: 'completed',
      } as Parameters<EventStreamHandlers['onEvent']>[0]));
      await waitFor(() => expect(chatStatus()).toBe('completed'));
      expect(await screen.findByText(answer.content)).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /Answer/ })).toBeNull();
    } finally { view.unmount(); }
  });

  it('shows the next question and no run while one is still open', async () => {
    serverReports(waiting('question-1') as never);
    send.mockImplementation(async () => {
      serverReports(waiting('question-2') as never);
      return { ok: true, json: async () => ({ status: 'awaiting_tool_approval', conversation_id: CONVERSATION_ID }) };
    });
    const view = render(<Chat />);
    try {
      fireEvent.click(await screen.findByRole('button', { name: 'Answer question-1' }));
      expect(await screen.findByRole('button', { name: 'Answer question-2' })).toBeInTheDocument();
      await waitFor(() => expect(chatStatus()).toBe('awaiting_tool_approval'));
    } finally { view.unmount(); }
  });

  it('shows the finished chat and says so when the answer came too late', async () => {
    serverReports(waiting('question-1') as never);
    send.mockImplementation(async () => {
      serverReports(finished);
      return { ok: true, json: async () => ({ status: 'running', conversation_id: CONVERSATION_ID, repeat: true, chat_status: 'completed' }) };
    });
    const view = render(<Chat />);
    try {
      fireEvent.click(await screen.findByRole('button', { name: 'Answer question-1' }));
      expect(await screen.findByText('This was already answered or stopped. What came first counts.')).toBeInTheDocument();
      await waitFor(() => expect(chatStatus()).toBe('completed'));
      expect(await screen.findByText(answer.content)).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /Answer/ })).toBeNull();
    } finally { view.unmount(); }
  });

  it('shows what became of the chat when somebody answered elsewhere and its run is over already', async () => {
    jest.useFakeTimers();
    const changes = installChangeStream();
    serverReports({ ...running, status: 'awaiting_tool_approval', pendingToolCalls: [{ id: 'write-1' }] } as never);
    const view = render(<Chat />);
    try {
      expect(await screen.findByRole('button', { name: 'Approve write-1' })).toBeInTheDocument();
      serverReports(finished);
      changes.changed('chats');
      await waitSeconds(40);
      expect(screen.getByText(answer.content)).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /Approve/ })).toBeNull();
    } finally { view.unmount(); jest.useRealTimers(); }
  });

  it('keeps the question when the answer did not arrive', async () => {
    serverReports(waiting('question-1') as never);
    send.mockRejectedValue(new Error('offline'));
    const view = render(<Chat />);
    try {
      fireEvent.click(await screen.findByRole('button', { name: 'Answer question-1' }));
      await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
      await waitFor(() => expect(chatStatus()).toBe('awaiting_tool_approval'));
      expect(screen.getByRole('button', { name: 'Answer question-1' })).toBeInTheDocument();
    } finally { view.unmount(); }
  });
});

const longChat = (from: number, to: number, status = 'running') => ({
  ...running,
  status,
  messages: Array.from({ length: to - from + 1 }, (_, index) => ({
    id: `m${from + index}`, role: 'assistant', content: `Message ${from + index}`, timestamp: from + index,
  })),
  transcriptWindow: { truncated: from > 1, loadedCount: to - from + 1, totalCount: to, source: 'durable-log' },
});
const shownMessages = () => screen.queryAllByTestId('message').map(message => message.textContent);
const messageRange = (from: number, to: number) => longChat(from, to).messages.map(message => message.content);
const finishRun = () => act(async () => latestStream().onEvent({
  type: 'run:done', conversationId: CONVERSATION_ID, seq: 9, timestamp: 4, status: 'completed',
} as Parameters<EventStreamHandlers['onEvent']>[0]));
const answersLater = () => {
  let answer!: (conversation: unknown) => void;
  mockGetConversation.mockReturnValue(new Promise(resolve => { answer = resolve; }));
  return (conversation: unknown) => act(async () => answer(conversation));
};

describe('refreshing the chat on screen', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    Object.defineProperty(globalThis, 'TextDecoder', { value: TextDecoder, configurable: true });
    Object.defineProperty(HTMLElement.prototype, 'scrollTo', { configurable: true, value: jest.fn() });
    mockSubscribeToEvents.mockReset().mockImplementation((_id: string, handlers: EventStreamHandlers) => {
      queueMicrotask(() => handlers.onOpen?.());
      return { close: jest.fn() };
    });
    mockStartCompletion.mockReset().mockReturnValue(new Promise(() => undefined));
    mockListConversations.mockReset().mockResolvedValue([running]);
    mockGetConversation.mockReset().mockResolvedValue(longChat(201, 400));
  });
  afterEach(() => { jest.useRealTimers(); });

  it('keeps every loaded message, what is open and the message box while a finished run is read again', async () => {
    const view = await joinRunningChat();
    try {
      mockGetConversation.mockResolvedValue(longChat(1, 400));
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Load full history' })); });
      fireEvent.click(screen.getByRole('button', { name: 'Tool details' }));
      expect(shownMessages()).toEqual(messageRange(1, 400));

      const answer = answersLater();
      await finishRun();
      expect(shownMessages()).toEqual(messageRange(1, 400));
      expect(screen.queryByText('Loading chat…')).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Send message' })).toBeEnabled();

      await answer(longChat(203, 402, 'completed'));
      expect(shownMessages()).toEqual(messageRange(1, 402));
      expect(screen.getByRole('button', { name: 'Tool details' })).toHaveAttribute('aria-pressed', 'true');
    } finally { view.unmount(); }
  });

  it('reads the whole history when messages between the loaded and the newest ones are missing', async () => {
    const view = await joinRunningChat();
    try {
      mockGetConversation.mockImplementation(async (_id: string, options?: { messageLimit?: number }) =>
        options?.messageLimit ? longChat(501, 700, 'completed') : longChat(1, 700, 'completed'));
      await finishRun();
      await waitFor(() => expect(shownMessages()).toEqual(messageRange(1, 700)));
    } finally { view.unmount(); }
  });

  it('keeps the chat when a refresh fails, says so in one line and tries again by itself', async () => {
    const view = await joinRunningChat();
    try {
      mockGetConversation.mockRejectedValue(new Error('offline'));
      await finishRun();
      expect(shownMessages()).toEqual(messageRange(201, 400));
      expect(screen.getByText('The newest messages could not be loaded. FLUJO keeps trying.')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Send message' })).toBeEnabled();

      await waitSeconds(6);
      mockGetConversation.mockResolvedValue(longChat(203, 402, 'completed'));
      await waitSeconds(6);
      expect(shownMessages()).toEqual(messageRange(201, 402));
      expect(screen.queryByText('The newest messages could not be loaded. FLUJO keeps trying.')).not.toBeInTheDocument();
    } finally { view.unmount(); }
  });

  it('keeps the message box off while a chat that never loaded is tried again', async () => {
    mockGetConversation.mockRejectedValue(new Error('offline'));
    const view = render(<Chat />);
    try {
      expect(await screen.findByText(`Could not load conversation ${CONVERSATION_ID}.`)).toBeInTheDocument();

      mockGetConversation.mockReturnValue(new Promise(() => undefined));
      await waitSeconds(6);
      expect(screen.getByRole('button', { name: 'Send message' })).toBeDisabled();
      expect(screen.getByText(`Could not load conversation ${CONVERSATION_ID}.`)).toBeInTheDocument();
    } finally { view.unmount(); }
  });

  it('opens a chat by itself once the server can be read again', async () => {
    mockGetConversation.mockRejectedValue(new Error('offline'));
    const view = render(<Chat />);
    try {
      expect(await screen.findByText(`Could not load conversation ${CONVERSATION_ID}.`)).toBeInTheDocument();
      mockGetConversation.mockResolvedValue(longChat(201, 400, 'completed'));
      await waitSeconds(6);
      expect(shownMessages()).toEqual(messageRange(201, 400));
    } finally { view.unmount(); }
  });

  it('keeps the loaded messages when the reply of a run has fewer of them', async () => {
    mockListConversations.mockResolvedValue([{ ...running, status: 'completed' }]);
    mockGetConversation.mockResolvedValue(longChat(201, 400, 'completed'));
    mockStartCompletion.mockResolvedValue({
      id: 'reply', status: 'completed', conversation_id: CONVERSATION_ID, messages: longChat(395, 402).messages,
    });
    const view = render(<Chat />);
    try {
      await waitFor(() => expect(shownMessages()).toEqual(messageRange(201, 400)));
      const answer = answersLater();
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Send message' })); });
      await waitFor(() => expect(chatStatus()).toBe('completed'));
      expect(shownMessages()).toEqual([...messageRange(201, 400), 'Next question']);

      const finishedChat = longChat(203, 402, 'completed');
      finishedChat.messages[198] = mockStartCompletion.mock.calls[0][0].messages[0];
      await answer(finishedChat);
      expect(shownMessages()).toEqual([...messageRange(201, 400), 'Next question', 'Message 402']);
    } finally { view.unmount(); }
  });

  it('keeps a message sent while the refresh is on its way', async () => {
    const view = await joinRunningChat();
    try {
      const answer = answersLater();
      await finishRun();
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Send message' })); });
      await answer(longChat(201, 400, 'completed'));
      expect(shownMessages()).toEqual([...messageRange(201, 400), 'Next question']);
      expect(chatStatus()).toBe('running');
    } finally { view.unmount(); }
  });

  it('keeps a message the server has not stored yet when the chat is read again', async () => {
    const view = await joinRunningChat();
    try {
      mockGetConversation.mockRejectedValue(new Error('offline'));
      await finishRun();
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Send message' })); });
      await waitFor(() => expect(mockStartCompletion).toHaveBeenCalledTimes(1));
      expect(shownMessages()).toContain('Next question');
      mockGetConversation.mockResolvedValue(longChat(203, 402, 'completed'));
      await waitSeconds(6);
      expect(shownMessages()).toEqual([...messageRange(201, 402), 'Next question']);
    } finally { view.unmount(); }
  });

  it('keeps a message that could not be sent when the chat is read again', async () => {
    const view = await joinRunningChat();
    try {
      mockGetConversation.mockRejectedValue(new Error('offline'));
      mockStartCompletion.mockRejectedValue(new Error('offline'));
      await finishRun();
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Send message' })); });
      await waitFor(() => expect(mockStartCompletion).toHaveBeenCalledTimes(1));
      expect(shownMessages()).toContain('Next question');
      mockGetConversation.mockResolvedValue(longChat(203, 402, 'completed'));
      await waitSeconds(6);
      expect(shownMessages()).toContain('Next question');
    } finally { view.unmount(); }
  });

  it('waits for the running read before it tries again', async () => {
    const view = await joinRunningChat();
    try {
      mockListConversations.mockResolvedValue([{ ...running, status: 'completed' }]);
      mockGetConversation.mockRejectedValue(new Error('offline'));
      await finishRun();
      mockGetConversation.mockClear();
      mockGetConversation.mockReturnValue(new Promise(() => undefined));
      await waitSeconds(60);
      expect(mockGetConversation).toHaveBeenCalledTimes(1);
    } finally { view.unmount(); }
  });

  it('keeps the finished answer when a message just missed the end of the run', async () => {
    const { chatService } = jest.requireMock('@/frontend/services/chat');
    const view = await joinRunningChat();
    try {
      let reply!: (value: unknown) => void;
      chatService.injectMessage.mockReturnValueOnce(new Promise(resolve => { reply = resolve; }));
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Send message' })); });
      mockGetConversation.mockResolvedValue(longChat(203, 402, 'completed'));
      await finishRun();
      expect(shownMessages()).toEqual(messageRange(201, 402));
      await act(async () => reply({ delivered: false }));
      await waitFor(() => expect(mockStartCompletion).toHaveBeenCalledTimes(1));
      expect(shownMessages()).toEqual([...messageRange(201, 402), 'Next question']);
    } finally { view.unmount(); }
  });

  it('reads the newest messages after a send that failed, also when an earlier read was overtaken by it', async () => {
    const view = await joinRunningChat();
    try {
      const answer = answersLater();
      await finishRun();
      let failSend!: (error: Error) => void;
      mockStartCompletion.mockReturnValue(new Promise((_resolve, reject) => { failSend = reject; }));
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Send message' })); });
      await waitFor(() => expect(mockStartCompletion).toHaveBeenCalledTimes(1));
      await answer(longChat(203, 402, 'completed'));
      expect(shownMessages()).toEqual([...messageRange(201, 400), 'Next question']);

      mockGetConversation.mockResolvedValue(longChat(203, 402, 'completed'));
      await act(async () => failSend(new Error('offline')));
      expect(shownMessages()).toEqual([...messageRange(201, 402), 'Next question']);
    } finally { view.unmount(); }
  });

  it('sends a message that failed before along when the chat is retried', async () => {
    mockListConversations.mockResolvedValue([{ ...running, status: 'completed' }]);
    mockGetConversation.mockResolvedValue(longChat(201, 400, 'completed'));
    mockStartCompletion.mockRejectedValueOnce(new Error('offline'));
    const view = render(<Chat />);
    try {
      await waitFor(() => expect(shownMessages()).toEqual(messageRange(201, 400)));
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Send message' })); });
      mockGetConversation.mockResolvedValue(longChat(1, 400, 'completed'));
      fireEvent.click(await screen.findByRole('button', { name: 'Retry' }));
      await waitFor(() => expect(mockStartCompletion).toHaveBeenCalledTimes(2));

      const { messages } = mockStartCompletion.mock.calls[1][0];
      expect(messages).toHaveLength(401);
      expect(messages[400]).toMatchObject({ role: 'user', content: 'Next question' });
    } finally { view.unmount(); }
  });

  it('keeps loaded messages when the run stops in the debugger', async () => {
    mockListConversations.mockResolvedValue([{ ...running, status: 'completed' }]);
    mockGetConversation.mockResolvedValue(longChat(201, 400, 'completed'));
    mockStartCompletion.mockResolvedValue({
      id: 'reply', status: 'paused_debug', conversation_id: CONVERSATION_ID,
      debugState: { updatedAt: 5, status: 'paused_debug', trackingInfo: { nodeExecutionTracker: [] }, messages: longChat(395, 401).messages },
    });
    const view = render(<Chat />);
    try {
      await waitFor(() => expect(shownMessages()).toEqual(messageRange(201, 400)));
      mockGetConversation.mockResolvedValue(longChat(202, 401, 'paused_debug'));
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Send message' })); });
      await waitFor(() => expect(chatStatus()).toBe('paused_debug'));
      expect(shownMessages()).toEqual([...messageRange(201, 401), 'Next question']);
    } finally { view.unmount(); }
  });
});
