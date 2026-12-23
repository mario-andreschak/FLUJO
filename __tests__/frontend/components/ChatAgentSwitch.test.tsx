import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { EventStreamHandlers } from '@/frontend/services/chat';
import { createHash } from 'node:crypto';
import { ReadableStream } from 'node:stream/web';
import { TextDecoder } from 'node:util';
import { readModelTurnInspection } from '@/frontend/services/chat/modelTurnInspection';
import { I18nProvider } from '@/frontend/contexts/I18nContext';
import { translate } from '@/frontend/i18n/core';
import { SUPPORTED_LOCALES } from '@/frontend/i18n/locales';
import type { PendingElicitation, PendingQuestion } from '@/frontend/components/Chat/ChatMessages';

const mockLoadFlows = jest.fn();
const mockListConversations = jest.fn();
const mockGetConversation = jest.fn();
const mockCreateConversation = jest.fn();
const mockSynthesizeQuickChat = jest.fn();
const mockUpdateConversationQuickChatConfig = jest.fn();
const mockUpdateConversationPersonaTarget = jest.fn();
const mockGetModelTurns = jest.fn();
const mockGetModelTurnInspection = jest.fn();
const mockUpdateConversationApproval = jest.fn();

async function inspectionFixture(value: unknown) {
  const bytes = Buffer.from(JSON.stringify(value));
  const records = Buffer.from(
    JSON.stringify({ kind: 'chunk', data: bytes.toString('base64') }) + '\n'
    + JSON.stringify({ kind: 'end', bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') }) + '\n',
  );
  return readModelTurnInspection({
    body: new ReadableStream({ start(controller) { controller.enqueue(records); controller.close(); } }),
    headers: { get: () => 'json-chunks-v1' },
  } as unknown as Response);
}
const mockSubscribeToEvents = jest.fn();
const mockSubscribeToSidebarEvents = jest.fn();
const mockStartCompletion = jest.fn();
const mockAskRefused = jest.fn();
let mockInitialConversationId: string | null = 'conversation-current';
let mockPhoneLayout = false;

jest.mock('next/navigation', () => ({
  useRouter: () => ({ push: jest.fn(), replace: jest.fn() }),
}));

jest.mock('@mui/material', () => ({
  ...jest.requireActual('@mui/material'),
  useMediaQuery: () => mockPhoneLayout,
}));

jest.mock('@/utils/storage', () => {
  const React = jest.requireActual<typeof import('react')>('react');
  const StorageKey = {
    CURRENT_CONVERSATION_ID: 'current-conversation-id',
    LAST_PICKED_FLOW_ID: 'last-picked-flow-id',
  };
  return {
    StorageKey,
    useLocalStorage: (key: string, initialValue: unknown) => {
      if (!Object.values(StorageKey).includes(key)) {
        throw new Error(`Server storage received a non-enum key: ${key}`);
      }
      return React.useState(
        key === StorageKey.CURRENT_CONVERSATION_ID
          ? mockInitialConversationId
          : initialValue,
      );
    },
  };
});

jest.mock('@/frontend/services/flow', () => ({
  flowService: {
    loadFlows: (...args: unknown[]) => mockLoadFlows(...args),
    getFlow: jest.fn(),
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
      getModelTurns: (...args: unknown[]) => mockGetModelTurns(...args),
      getModelTurnInspection: (...args: unknown[]) => mockGetModelTurnInspection(...args),
      subscribeToSidebarEvents: (...args: unknown[]) => mockSubscribeToSidebarEvents(...args),
      subscribeToEvents: (...args: unknown[]) => mockSubscribeToEvents(...args),
      updateConversationFlow: jest.fn(),
      updateConversationQuickChatConfig: (...args: unknown[]) => mockUpdateConversationQuickChatConfig(...args),
      updateConversationApproval: (...args: unknown[]) => mockUpdateConversationApproval(...args),
      updateConversationTitle: jest.fn(),
      createConversation: (...args: unknown[]) => mockCreateConversation(...args),
      updateConversationPersonaTarget: (...args: unknown[]) => mockUpdateConversationPersonaTarget(...args),
      deleteConversation: jest.fn(),
      deleteConversations: jest.fn(),
      cancel: jest.fn(),
      injectMessage: jest.fn(),
      respondToToolCall: jest.fn(),
      debugContinue: jest.fn(),
      debugStep: jest.fn(),
      setBreakpoints: jest.fn(),
      synthesizeQuickChat: (...args: unknown[]) => mockSynthesizeQuickChat(...args),
      // The goal bar (#1225) reads the chat's goal; these conversations have none.
      getChatGoal: jest.fn(async () => null),
      // A chat whose run ended in an error asks whether sub-flows can be recovered.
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

jest.mock('@/frontend/components/Chat/FlowSelector', () => ({
  __esModule: true,
  default: ({ onSelectFlow }: { onSelectFlow: (id: string) => void }) => (
    <button type="button" onClick={() => onSelectFlow('flow-writing')}>Choose Writing Agent</button>
  ),
}));

jest.mock('@/frontend/components/Chat/ChatTargetSelector', () => ({
  __esModule: true,
  default: ({
    selectedPersonaId,
    selectedPersonaBehaviorSlotKey,
    selectedModelId,
    onSelectFlow,
    onSelectPersona,
    onSelectModel,
    fullScreenPicker,
    onStartConsult,
  }: {
    selectedPersonaId?: string | null;
    selectedPersonaBehaviorSlotKey?: string | null;
    selectedModelId?: string | null;
    onSelectFlow: (id: string) => void;
    onSelectPersona: (id: string, behaviorSlotKey: string) => void;
    onSelectModel?: (modelId: string) => void;
    fullScreenPicker?: boolean;
    onStartConsult?: (payload: { participants: unknown[] }) => Promise<void>;
  }) => (
    <div
      data-testid="target-selector"
      data-persona={selectedPersonaId ?? ''}
      data-behavior={selectedPersonaBehaviorSlotKey ?? ''}
      data-model={selectedModelId ?? ''}
      data-full-screen={String(Boolean(fullScreenPicker))}
    >
      <button type="button" onClick={() => onSelectFlow('flow-writing')}>Choose Writing Agent</button>
      <button type="button" onClick={() => onSelectPersona('persona-ada', 'research')}>Choose Ada Persona</button>
      {onSelectModel && (
        <button type="button" onClick={() => onSelectModel('model-gpt5')}>Choose GPT-5 Model</button>
      )}
      <button hidden type="button" data-testid="ask-guest" onClick={() => { onStartConsult?.({ participants: [{ name: 'Guest', modelId: 'model-gpt5' }] }).catch(mockAskRefused); }} />
    </div>
  ),
}));

jest.mock('@/frontend/components/Chat/McpAppFrame', () => ({
  MAX_MCP_APP_CONTEXT_BYTES: 1_000_000,
  jsonUtf8ByteLength: () => 0,
}));

// Hidden from the accessibility tree so role queries elsewhere are unaffected.
jest.mock('@/frontend/components/Chat/ChatHistory', () => ({
  __esModule: true,
  default: ({ conversations, onSelectConversation }: {
    conversations?: Array<{ id: string }>;
    onSelectConversation?: (id: string) => void;
  }) => (
    <div hidden>
      {conversations?.map((conversation) => (
        <button key={conversation.id} type="button" data-testid={`open-${conversation.id}`} onClick={() => onSelectConversation?.(conversation.id)} />
      ))}
    </div>
  ),
}));
jest.mock('@/frontend/components/Chat/ChatMessages', () => ({
  __esModule: true,
  default: ({ messages, onToggleDisabled, pendingQuestion, pendingElicitation, pendingToolCalls, onApproveToolCall, onAnswerQuestion, onDeclineQuestion, onSubmitElicitation, onCancelElicitation }: {
    messages?: unknown[];
    onToggleDisabled: (id: string) => void;
    pendingToolCalls?: Array<{ id: string; function: { name: string } }> | null;
    onApproveToolCall?: (id: string) => void;
    pendingQuestion?: PendingQuestion | null;
    pendingElicitation?: PendingElicitation | null;
    onAnswerQuestion: (id: string, answers: string[][]) => void;
    onDeclineQuestion: (id: string) => void;
    onSubmitElicitation: (id: string, content: Record<string, string>) => void;
    onCancelElicitation: (id: string) => void;
  }) => (
    <>
      <div data-testid="rendered-message-count">{messages?.length ?? 0}</div>
      <div data-testid="last-message-text">{String((messages?.at(-1) as { content?: unknown } | undefined)?.content ?? '')}</div>
      {(messages as Array<{ id: string; content?: unknown; disabled?: boolean }> | undefined)?.map((message) => (
        <button hidden key={message.id} type="button" data-testid={message.disabled ? 'disabled-message' : 'usual-message'} onClick={() => onToggleDisabled(message.id)}>{String(message.content)}</button>
      ))}
      {pendingToolCalls?.length ? <div data-testid="approval-card">{pendingToolCalls.map((call) => call.function.name).join(',')}</div> : null}
      {pendingToolCalls?.map((call) => (
        <button key={call.id} type="button" onClick={() => onApproveToolCall?.(call.id)}>{`Approve ${call.function.name}`}</button>
      ))}
      {pendingQuestion && <>
        <button type="button" onClick={() => onAnswerQuestion(pendingQuestion.questionId, [['Retained answer']])}>Answer pending question</button>
        <button type="button" onClick={() => onDeclineQuestion(pendingQuestion.questionId)}>Decline pending question</button>
      </>}
      {pendingElicitation && <>
        <button type="button" onClick={() => onSubmitElicitation(pendingElicitation.elicitationId, { note: 'Retained form' })}>Submit pending form</button>
        <button type="button" onClick={() => onCancelElicitation(pendingElicitation.elicitationId)}>Cancel pending form</button>
      </>}
    </>
  ),
}));
jest.mock('@/frontend/components/Chat/QuickChatModelControls', () => ({
  __esModule: true,
  default: ({
    modelId,
    overrides,
    onChangeModel,
    onChangeOverrides,
  }: {
    modelId: string | null;
    overrides?: { reasoningEffort?: string };
    onChangeModel: (modelId: string) => void;
    onChangeOverrides: (overrides: { reasoningEffort?: string } | undefined) => void;
  }) => (
    <div
      data-testid="quickchat-model-controls"
      data-model={modelId ?? ''}
      data-effort={overrides?.reasoningEffort ?? ''}
    >
      <button type="button" onClick={() => onChangeModel('model-gemini')}>Composer switch model</button>
      <button type="button" onClick={() => onChangeOverrides({ reasoningEffort: 'high' })}>Composer set high effort</button>
    </div>
  ),
}));

jest.mock('@/frontend/components/Chat/ChatInput', () => {
  const React = jest.requireActual<typeof import('react')>('react');
  const MockChatInput = ({ disabled, onSendMessage, requireApproval, onRequireApprovalChange, modelControl }: {
    disabled?: boolean;
    onSendMessage: (content: string) => void;
    requireApproval?: boolean;
    onRequireApprovalChange?: (value: boolean) => void;
    modelControl?: React.ReactNode;
  }) => {
    const [draft, setDraft] = React.useState('');
    return (
      <div data-testid="chat-input" data-disabled={String(Boolean(disabled))}>
        <input
          aria-label="Composer draft"
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
        />
        <button hidden type="button" data-testid="send-draft" onClick={() => onSendMessage(draft)} />
        {modelControl}
        {onRequireApprovalChange && (
          <label>
            <input
              type="checkbox"
              checked={Boolean(requireApproval)}
              onChange={(event) => onRequireApprovalChange(event.target.checked)}
            />
            Require tool approvals
          </label>
        )}
      </div>
    );
  };
  return { __esModule: true, default: MockChatInput };
});
jest.mock('@/frontend/components/Chat/DevCanvasDock', () => ({ __esModule: true, default: () => null }));
jest.mock('@/frontend/components/Chat/LiveRunIndicator', () => ({ __esModule: true, default: () => null }));
// The card itself has its own tests; here it only says that a second opinion moved on.
jest.mock('@/frontend/components/Chat/ChatConsultCard', () => ({
  __esModule: true,
  default: ({ onProgress }: { onProgress?: () => void }) => (
    <button hidden type="button" data-testid="second-opinion-moved-on" onClick={onProgress} />
  ),
}));
jest.mock('@/frontend/components/Chat/TodoDock', () => ({ __esModule: true, default: () => null }));
jest.mock('@/frontend/components/Chat/ConversationStats', () => ({ __esModule: true, default: () => null }));
jest.mock('@/frontend/components/Chat/QuickChatDialog', () => ({
  __esModule: true,
  default: ({ open, onClose }: { open: boolean; onClose: () => void }) => open ? (
    <div role="dialog" aria-label="Quick chat">
      <button type="button" onClick={onClose}>Close Quick chat</button>
    </div>
  ) : null,
}));
jest.mock('@/frontend/components/Chat/DebuggerCanvas', () => ({ __esModule: true, default: () => null }));
jest.mock('@/frontend/components/Chat/ExecutedFlowPanel', () => ({ __esModule: true, default: () => null }));
jest.mock('@/frontend/components/shared/Spinner', () => ({ __esModule: true, default: () => null }));
jest.mock('@/utils/logger', () => ({
  createLogger: () => ({
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    verbose: jest.fn(),
  }),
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
import { flowService } from '@/frontend/services/flow';
import { meetingsService } from '@/frontend/services/meetings';

const conversationSummary = {
  id: 'conversation-current',
  title: 'Draft a launch',
  flowId: 'flow-research',
  createdAt: 1,
  updatedAt: 2,
  lastUserMessageAt: 2,
  status: 'completed',
};

const detailedConversation = {
  ...conversationSummary,
  messages: [
    { id: 'message-user', role: 'user', content: 'Help me plan it', timestamp: 1 },
  ],
};

describe('Talk conversation Agent switch terminology', () => {
  beforeEach(() => {
    Object.defineProperty(globalThis, 'TextDecoder', { value: TextDecoder, configurable: true });
    mockInitialConversationId = 'conversation-current';
    mockPhoneLayout = false;
    Object.defineProperty(HTMLElement.prototype, 'scrollTo', {
      configurable: true,
      value: jest.fn(),
    });
    Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
      configurable: true,
      value: jest.fn(),
    });
    mockLoadFlows.mockReset().mockResolvedValue([
      { id: 'flow-research', name: 'Research Agent', nodes: [], edges: [] },
      { id: 'flow-writing', name: 'Writing Agent', nodes: [], edges: [] },
    ]);
    mockListConversations.mockReset().mockResolvedValue([conversationSummary]);
    mockGetConversation.mockReset().mockResolvedValue(detailedConversation);
    mockCreateConversation.mockReset();
    mockSynthesizeQuickChat.mockReset();
    mockUpdateConversationQuickChatConfig.mockReset();
    mockUpdateConversationPersonaTarget.mockReset();
    mockGetModelTurns.mockReset().mockResolvedValue({ turns: [] });
    mockGetModelTurnInspection.mockReset();
    mockSubscribeToEvents.mockReset().mockImplementation(() => ({ close: jest.fn() }));
    mockSubscribeToSidebarEvents.mockReset().mockImplementation(() => ({ close: jest.fn() }));
    mockStartCompletion.mockReset();
    mockUpdateConversationApproval.mockReset().mockResolvedValue(conversationSummary);
  });

  const approvalBox = () => screen.getByRole('checkbox', { name: translate('en', 'chat.input.requireApprovals') });

  it('puts the tool approval box back and says so when saving it fails (#1284)', async () => {
    mockUpdateConversationApproval.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    render(<Chat />);
    // Toggle after the conversation has loaded, as a person would.
    await waitFor(() => expect(mockGetConversation).toHaveBeenCalled());
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    const box = approvalBox();
    expect(box).not.toBeChecked();

    fireEvent.click(box);

    await waitFor(() => expect(mockUpdateConversationApproval).toHaveBeenCalledWith('conversation-current', true));
    expect(await screen.findByText(translate('en', 'chat.page.approvalSaveFailed'))).toBeInTheDocument();
    expect(approvalBox()).not.toBeChecked();
  });

  it('says a save failed also in a chat whose last run ended in an error, such as a Stop (#1284)', async () => {
    const stopped = { ...detailedConversation, status: 'error', lastError: { message: 'Execution cancelled by user.', code: 'CANCELLED' } };
    mockListConversations.mockResolvedValue([{ ...conversationSummary, status: 'error' }]);
    mockGetConversation.mockResolvedValue(stopped);
    mockUpdateConversationApproval.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    render(<Chat />);
    await waitFor(() => expect(mockGetConversation).toHaveBeenCalled());
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });

    fireEvent.click(approvalBox());

    expect(await screen.findByText(translate('en', 'chat.page.approvalSaveFailed'))).toBeInTheDocument();
    expect(approvalBox()).not.toBeChecked();
  });

  it('shows the stopped banner rather than an error banner when opening a stopped helper chat (#1760)', async () => {
    const cancelledRecovery = {
      version: 1 as const,
      runId: 'run-stop',
      attemptId: 'attempt-stop',
      attempt: 1,
      classification: 'cancelled' as const,
      startedAt: 1,
      updatedAt: 20,
      failure: {
        category: 'user_cancelled' as const,
        message: 'Execution was cancelled by the user.',
        retryable: false,
      },
    };
    const stoppedHelper = {
      ...detailedConversation,
      title: 'slow one',
      status: 'error' as const,
      recovery: cancelledRecovery,
    };
    mockListConversations.mockResolvedValue([{ ...conversationSummary, title: 'slow one', status: 'error', recovery: cancelledRecovery }]);
    mockGetConversation.mockResolvedValue(stoppedHelper);

    render(<Chat />);

    expect(await screen.findByText(translate('en', 'chat.page.stopped'))).toBeInTheDocument();
    expect(screen.queryByText(translate('en', 'chat.page.endedError'))).not.toBeInTheDocument();
  });

  it('still shows the error banner when opening a helper chat that genuinely failed (#1760)', async () => {
    const failedRecovery = {
      version: 1 as const,
      runId: 'run-fail',
      attemptId: 'attempt-fail',
      attempt: 1,
      classification: 'permanent_failure' as const,
      startedAt: 1,
      updatedAt: 21,
      failure: {
        category: 'provider_failure' as const,
        message: 'Provider returned 500',
        retryable: false,
      },
    };
    const failedHelper = {
      ...detailedConversation,
      title: 'broken helper',
      status: 'error' as const,
      recovery: failedRecovery,
      lastError: { message: 'Provider returned 500', errorClass: 'provider' as const },
    };
    mockListConversations.mockResolvedValue([{ ...conversationSummary, title: 'broken helper', status: 'error', recovery: failedRecovery }]);
    mockGetConversation.mockResolvedValue(failedHelper);

    render(<Chat />);

    expect(await screen.findByText('Provider returned 500')).toBeInTheDocument();
    expect(screen.queryByText(translate('en', 'chat.page.stopped'))).not.toBeInTheDocument();
  });

  it('keeps the tool approval box quietly when the save works (#1284)', async () => {
    render(<Chat />);
    // Toggle after the conversation has loaded, as a person would.
    await waitFor(() => expect(mockGetConversation).toHaveBeenCalled());
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    const box = approvalBox();

    fireEvent.click(box);

    await waitFor(() => expect(mockUpdateConversationApproval).toHaveBeenCalledWith('conversation-current', true));
    await waitFor(() => expect(approvalBox()).toBeChecked());
    expect(screen.queryByText(translate('en', 'chat.page.approvalSaveFailed'))).not.toBeInTheDocument();
  });

  it('recovers the viewed snapshot before reconnecting and cancels recovery on unmount', async () => {
    const running = { ...detailedConversation, status: 'running' };
    mockListConversations.mockResolvedValue([running]);
    mockGetConversation.mockResolvedValue(running);
    const { unmount } = render(<Chat />);
    await waitFor(() => expect(mockSubscribeToEvents).toHaveBeenCalledTimes(1));
    jest.useFakeTimers();
    try {
      const handlers = mockSubscribeToEvents.mock.calls[0][1] as EventStreamHandlers;
      let complete!: (value: typeof running) => void;
      mockGetConversation.mockReturnValueOnce(new Promise(resolve => { complete = resolve; }));
      act(() => handlers.onReset?.({ version: 1, reason: 'replay-gap', recovery: 'reload-snapshot', nextSeq: 42 }));
      act(() => jest.advanceTimersByTime(3000));
      expect(mockSubscribeToEvents).toHaveBeenCalledTimes(1);
      await act(async () => complete(running));
      act(() => jest.advanceTimersByTime(3000));
      expect(mockSubscribeToEvents).toHaveBeenCalledTimes(2);
      expect(mockSubscribeToEvents).toHaveBeenLastCalledWith('conversation-current', expect.objectContaining({ onReset: expect.any(Function) }), 42, { activityOnly: true });
      const current = mockSubscribeToEvents.mock.calls[1][1] as EventStreamHandlers;
      await act(async () => current.onReset?.({ version: 1, reason: 'slow-consumer', recovery: 'reload-snapshot', nextSeq: 50 }));
      unmount();
      act(() => jest.advanceTimersByTime(3000));
      expect(mockSubscribeToEvents).toHaveBeenCalledTimes(2);
      expect(mockCreateConversation).not.toHaveBeenCalled();
    } finally { unmount(); jest.useRealTimers(); }
  });
  it('keeps loading visible and preserves the composer while the Persona conversation opens', async () => {
    mockInitialConversationId = null;
    const personaConversation = {
      ...conversationSummary,
      flowId: null,
      personaId: 'persona-ada',
      messages: [],
    };
    let resolveList!: (items: typeof personaConversation[]) => void;
    let resolveDetails!: (conversation: typeof personaConversation) => void;
    mockListConversations.mockReturnValue(new Promise(resolve => { resolveList = resolve; }));
    mockGetConversation.mockReturnValue(new Promise(resolve => { resolveDetails = resolve; }));

    render(<Chat />);

    expect(screen.getByText('Loading conversations…').closest('[role="status"]')).toHaveAttribute('aria-live', 'polite');
    expect(screen.getByText('Loading chat…').closest('[role="status"]')).toHaveAttribute('aria-atomic', 'true');
    expect(screen.queryByText(/Create a new conversation to start chatting|Select a conversation or create a new one/)).not.toBeInTheDocument();
    expect(screen.getByTestId('chat-input')).toHaveAttribute('data-disabled', 'true');
    fireEvent.change(screen.getByLabelText('Composer draft'), { target: { value: 'My first Persona question' } });

    await act(async () => { resolveList([personaConversation]); });
    await waitFor(() => expect(mockGetConversation).toHaveBeenCalled());
    expect(screen.queryByText('Loading conversations…')).not.toBeInTheDocument();
    expect(screen.getByText('Loading chat…')).toBeInTheDocument();
    expect(screen.queryByText(/Create a new conversation to start chatting|Select a conversation or create a new one/)).not.toBeInTheDocument();
    expect(screen.getByLabelText('Composer draft')).toHaveValue('My first Persona question');
    expect(screen.getByTestId('chat-input')).toHaveAttribute('data-disabled', 'true');

    await act(async () => { resolveDetails(personaConversation); });
    await waitFor(() => expect(screen.getByTestId('rendered-message-count')).toHaveTextContent('0'));
    expect(screen.queryByText('Loading chat…')).not.toBeInTheDocument();
    expect(screen.getByLabelText('Composer draft')).toHaveValue('My first Persona question');
    expect(screen.getByTestId('chat-input')).toHaveAttribute('data-disabled', 'false');
  });

  it('shows the first-conversation guidance only after an empty list has loaded', async () => {
    mockInitialConversationId = null;
    let resolveList!: (items: unknown[]) => void;
    mockListConversations.mockReturnValue(new Promise(resolve => { resolveList = resolve; }));

    render(<Chat />);

    expect(screen.getByText('Loading chat…')).toBeInTheDocument();
    expect(screen.queryByText('Create a new conversation to start chatting.')).not.toBeInTheDocument();
    await act(async () => { resolveList([]); });
    expect(await screen.findByText('Create a new conversation to start chatting.')).toBeInTheDocument();
    expect(screen.queryByText('Loading chat…')).not.toBeInTheDocument();
    expect(mockGetConversation).not.toHaveBeenCalled();
  });

  it.each([true, false])('opens Quick chat from an empty phone with saved agents: %s', async (hasSavedAgents) => {
    mockPhoneLayout = true;
    mockInitialConversationId = null;
    mockListConversations.mockResolvedValue([]);
    if (!hasSavedAgents) mockLoadFlows.mockResolvedValue([]);
    render(<Chat />);

    const quickChat = await screen.findByRole('button', { name: 'Quick chat' });
    expect(screen.getByTestId('target-selector')).toHaveAttribute('data-full-screen', 'true');
    if (hasSavedAgents) expect(screen.getByRole('button', { name: 'New conversation' })).toBeInTheDocument();
    else expect(screen.queryByRole('button', { name: 'New conversation' })).not.toBeInTheDocument();
    expect(screen.queryByRole('dialog', { name: 'Quick chat' })).not.toBeInTheDocument();

    fireEvent.click(quickChat);
    expect(await screen.findByRole('dialog', { name: 'Quick chat' })).toBeInTheDocument();
    expect(mockCreateConversation).not.toHaveBeenCalled();
    expect(mockSynthesizeQuickChat).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Close Quick chat' }));
    expect(screen.queryByRole('dialog', { name: 'Quick chat' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Quick chat' })).toBeInTheDocument();
  });

  it.each([
    ['New conversation', 'flow-research'],
    ['Choose Writing Agent', 'flow-writing'],
    ['Choose Ada Persona', null],
  ] as const)('preserves %s from the empty phone', async (buttonName, flowId) => {
    mockPhoneLayout = true;
    mockInitialConversationId = null;
    mockListConversations.mockResolvedValue([]);
    if (flowId === null) mockLoadFlows.mockResolvedValue([]);
    const createdSummary = {
      ...conversationSummary,
      id: 'conversation-phone',
      flowId,
      ...(flowId === null ? { personaId: 'persona-ada', personaBehaviorSlotKey: 'research' } : {}),
    };
    mockCreateConversation.mockResolvedValue(createdSummary);
    mockGetConversation.mockResolvedValue({ ...createdSummary, messages: [] });
    render(<Chat />);

    fireEvent.click(await screen.findByRole('button', { name: buttonName }));
    await waitFor(() => expect(mockCreateConversation).toHaveBeenCalledTimes(1));
    expect(mockCreateConversation).toHaveBeenCalledWith(expect.objectContaining({
      flowId,
      ...(flowId === null ? { personaTargetId: 'persona-ada', personaBehaviorSlotKey: 'research' } : {}),
    }));
    expect(mockSynthesizeQuickChat).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog', { name: 'Quick chat' })).not.toBeInTheDocument();
    expect(await screen.findByTestId('chat-input')).toHaveAttribute('data-disabled', 'false');
  });

  it('renders the current transcript in Live and the archived snapshot in History', async () => {
    const turns = [1, 2].map(index => ({
      id: `dispatch-${index}`,
      conversationId: conversationSummary.id,
      node: { nodeId: `node-${index}`, nodeName: `Node ${index}` },
      modelId: 'model-1',
      modelName: 'Example Model',
      adapter: 'openai',
      operation: 'chat.completions.create',
      timestamp: index * 1_000,
      outcome: 'completed' as const,
      attempt: index,
      canonicalMessageCount: index + 1,
      wireMessageCount: index + 1,
      mediaCount: 0,
      archiveVersion: 1 as const,
    }));
    const historicalMessages = [
      { id: 'system', role: 'system', content: 'Hidden system prompt', timestamp: 1 },
      { id: 'user-1', role: 'user', content: 'First question', timestamp: 2 },
      { id: 'assistant-1', role: 'assistant', content: 'First answer', timestamp: 3 },
    ];
    mockGetConversation.mockResolvedValue({
      ...detailedConversation,
      messages: [
        ...historicalMessages.slice(1),
        { id: 'user-2', role: 'user', content: 'Second question', timestamp: 4 },
        { id: 'assistant-2', role: 'assistant', content: 'Second answer', timestamp: 5 },
      ],
    });
    mockGetModelTurns.mockResolvedValue({ turns });
    mockGetModelTurnInspection.mockImplementation(async (_conversationId: string, dispatchId: string) => inspectionFixture({
      version: 1,
      entry: turns.find(turn => turn.id === dispatchId),
      canonicalMessages: dispatchId === 'dispatch-1'
        ? historicalMessages.slice(0, 2)
        : historicalMessages,
      genericWire: [],
      sdkRequest: { dispatchId },
      media: [],
    }));

    render(<Chat />);

    const chatButton = await screen.findByRole('button', { name: 'Chat' });
    expect(chatButton).toHaveAttribute('aria-pressed', 'true');
    // The newest model-turn snapshot is a pre-dispatch input and therefore
    // lacks the assistant response it produced. Live must use the current
    // conversation, which contains both completed exchanges.
    await waitFor(() => expect(screen.getByTestId('rendered-message-count')).toHaveTextContent('4'));

    fireEvent.click(screen.getByRole('option', { name: /1\. Node 1/ }));

    expect(chatButton).toHaveAttribute('aria-pressed', 'true');
    // History shows the original canonical archive as chat bubbles through the
    // actual inspector. The selected boundary contains one user message and no
    // assistant response; the system prompt sits apart from the bubbles.
    const archive = await screen.findByTestId('model-turn-canonical-bubbles');
    await waitFor(() => expect(within(archive).getByTestId('rendered-message-count')).toHaveTextContent('1'));
    expect(within(archive).getByTestId('last-message-text')).toHaveTextContent('First question');
    expect(archive).not.toHaveTextContent('First answer');
    expect(archive).not.toHaveTextContent('Second question');

    const modelInputButton = screen.getByRole('button', { name: /Model input/i });
    fireEvent.click(modelInputButton);
    expect(modelInputButton).toHaveAttribute('aria-pressed', 'true');

    const requestDetailButton = await screen.findByRole('button', { name: 'Request Detail' });
    fireEvent.click(requestDetailButton);
    expect(requestDetailButton).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('model-turn-inspector-header')).toHaveStyle({ position: 'sticky' });

    fireEvent.click(screen.getByRole('option', { name: /2\. Node 2/ }));

    expect(modelInputButton).toHaveAttribute('aria-pressed', 'true');
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Request Detail' })).toHaveAttribute('aria-pressed', 'true');
    });
  });

  it('confirms switching an active conversation to another Agent', async () => {
    render(<Chat />);

    await waitFor(() => expect(screen.getByTestId('rendered-message-count')).toHaveTextContent('1'));
    fireEvent.click(screen.getByRole('button', { name: 'Choose Writing Agent' }));

    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('heading', { name: 'Switch agent?' })).toBeInTheDocument();
    expect(dialog).toHaveTextContent('current agent');
    expect(dialog).toHaveTextContent('Writing Agent');
    expect(dialog).toHaveTextContent('that agent’s starting point');
    expect(within(dialog).getByRole('button', { name: 'Switch agent' })).toBeInTheDocument();
    expect(dialog).not.toHaveTextContent(/\bflow\b/i);
  });

  it('creates a distinct Persona conversation from a fresh Flow draft and preserves composer text', async () => {
    const freshConversation = {
      id: 'conversation-current',
      title: 'Fresh Flow draft',
      flowId: 'flow-research',
      createdAt: 1,
      updatedAt: 2,
      messages: [],
    };
    const createdSummary = {
      id: 'conversation-persona',
      title: 'New conversation',
      flowId: null,
      personaId: 'persona-ada',
      personaBehaviorSlotKey: 'research',
      createdAt: 3,
      updatedAt: 3,
    };
    mockListConversations.mockResolvedValueOnce([freshConversation]);
    mockGetConversation.mockImplementation(async (id: string) => (
      id === createdSummary.id ? { ...createdSummary, messages: [] } : freshConversation
    ));
    mockCreateConversation.mockResolvedValue(createdSummary);

    render(<Chat />);

    await waitFor(() => expect(screen.getByTestId('rendered-message-count')).toHaveTextContent('0'));
    fireEvent.change(screen.getByLabelText('Composer draft'), { target: { value: 'Keep this thought' } });
    fireEvent.click(screen.getByRole('button', { name: 'Choose Ada Persona' }));

    await waitFor(() => expect(mockCreateConversation).toHaveBeenCalledTimes(1));
    expect(mockCreateConversation).toHaveBeenCalledWith(expect.objectContaining({
      flowId: null,
      personaTargetId: 'persona-ada',
      personaBehaviorSlotKey: 'research',
    }));
    expect(mockUpdateConversationPersonaTarget).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.getByTestId('target-selector')).toHaveAttribute('data-persona', 'persona-ada'));
    expect(screen.getByTestId('target-selector')).toHaveAttribute('data-behavior', 'research');
    expect(screen.getByLabelText('Composer draft')).toHaveValue('Keep this thought');
  });

  it('keeps the original Flow draft selected when Persona creation fails', async () => {
    const freshConversation = {
      id: 'conversation-current',
      title: 'Fresh Flow draft',
      flowId: 'flow-research',
      createdAt: 1,
      updatedAt: 2,
      messages: [],
    };
    mockListConversations.mockResolvedValueOnce([freshConversation]);
    mockGetConversation.mockResolvedValue(freshConversation);
    mockCreateConversation.mockRejectedValue(new Error('creation rejected'));

    render(<Chat />);

    await waitFor(() => expect(screen.getByTestId('rendered-message-count')).toHaveTextContent('0'));
    fireEvent.change(screen.getByLabelText('Composer draft'), { target: { value: 'Do not lose this' } });
    fireEvent.click(screen.getByRole('button', { name: 'Choose Ada Persona' }));

    expect(await screen.findByText(/creation rejected/)).toBeInTheDocument();
    expect(screen.getByTestId('target-selector')).toHaveAttribute('data-persona', '');
    expect(screen.getByLabelText('Composer draft')).toHaveValue('Do not lose this');
    expect(mockUpdateConversationPersonaTarget).not.toHaveBeenCalled();
  });

  it('coalesces repeated Persona selection while creation is pending', async () => {
    const freshConversation = {
      id: 'conversation-current',
      title: 'Fresh Flow draft',
      flowId: 'flow-research',
      createdAt: 1,
      updatedAt: 2,
      messages: [],
    };
    const createdSummary = {
      id: 'conversation-persona',
      title: 'New conversation',
      flowId: null,
      personaId: 'persona-ada',
      personaBehaviorSlotKey: 'research',
      createdAt: 3,
      updatedAt: 3,
    };
    let resolveCreate!: (value: typeof createdSummary) => void;
    mockListConversations.mockResolvedValueOnce([freshConversation]);
    mockGetConversation.mockImplementation(async (id: string) => (
      id === createdSummary.id ? { ...createdSummary, messages: [] } : freshConversation
    ));
    mockCreateConversation.mockReturnValue(new Promise((resolve) => { resolveCreate = resolve; }));

    render(<Chat />);

    await waitFor(() => expect(screen.getByTestId('rendered-message-count')).toHaveTextContent('0'));
    const personaButton = screen.getByRole('button', { name: 'Choose Ada Persona' });
    fireEvent.click(personaButton);
    fireEvent.click(personaButton);
    expect(mockCreateConversation).toHaveBeenCalledTimes(1);

    resolveCreate(createdSummary);
    await waitFor(() => expect(screen.getByTestId('target-selector')).toHaveAttribute('data-persona', 'persona-ada'));
  });

  it('keeps the composer enabled for a Persona draft without a Flow id', async () => {
    const personaConversation = {
      id: 'conversation-current',
      title: 'Ask Ada',
      flowId: null,
      personaId: 'persona-ada',
      createdAt: 1,
      updatedAt: 2,
      messages: [],
    };
    mockListConversations.mockResolvedValueOnce([personaConversation]);
    mockGetConversation.mockResolvedValueOnce(personaConversation);

    render(<Chat />);

    await waitFor(() => expect(screen.getByTestId('chat-input')).toHaveAttribute('data-disabled', 'false'));
  });

  const pendingConversation = {
    ...detailedConversation, status: 'running', flowId: null, personaId: 'persona-ada',
    pendingInputs: { nextSeq: 1,
      questions: [{ questionId: 'pending-question', createdAt: 1, questions: [{ prompt: 'Choose', options: ['Retained answer'] }] }],
      elicitations: [{ elicitationId: 'pending-form', createdAt: 1, message: 'Review', requestedSchema: { properties: { note: { type: 'string' } } } }],
    },
  };

  it('shows the approval card again after a reload while a running agent waits on a tool (#1284)', async () => {
    const waiting = {
      ...detailedConversation, status: 'running',
      pendingInputs: { nextSeq: 1, questions: [], elicitations: [],
        toolCalls: [{ id: 'sdk-1', type: 'function', function: { name: 'send_email', arguments: '{"to":"a@b.c"}' } }] },
    };
    mockListConversations.mockResolvedValue([waiting]);
    mockGetConversation.mockResolvedValue(waiting);

    const view = render(<Chat />);
    try {
      expect(await screen.findByTestId('approval-card')).toHaveTextContent('send_email');
    } finally { view.unmount(); }
  });

  it('streams the reply in short batches and paints the rest at once when the next event arrives', async () => {
    const running = { ...detailedConversation, status: 'running' };
    mockListConversations.mockResolvedValue([{ ...conversationSummary, status: 'running' }]);
    mockGetConversation.mockResolvedValue(running);
    const delta = (seq: number, text: string) => ({
      type: 'model:delta', conversationId: 'conversation-current', messageId: 'assistant-1', seq, timestamp: seq, delta: text,
    }) as never;

    const view = render(<Chat />);
    try {
      await waitFor(() => expect(screen.getByTestId('rendered-message-count')).toHaveTextContent('1'));
      await waitFor(() => expect(mockSubscribeToEvents).toHaveBeenCalled());
      const handlers = mockSubscribeToEvents.mock.calls.at(-1)![1] as EventStreamHandlers;

      act(() => handlers.onEvent(delta(1, 'Hello ')));
      expect(screen.getByTestId('last-message-text')).not.toHaveTextContent('Hello');
      await waitFor(() => expect(screen.getByTestId('last-message-text')).toHaveTextContent('Hello'));

      act(() => {
        handlers.onEvent(delta(2, 'world'));
        handlers.onEvent({
          type: 'node:enter', conversationId: 'conversation-current', seq: 3, timestamp: 3,
          node: { nodeId: 'node-writer', nodeName: 'Writer' },
        } as never);
      });
      expect(screen.getByTestId('last-message-text')).toHaveTextContent('Hello world');
    } finally { view.unmount(); }
  });

  it('drops the approval card and shows the saved approval setting when switching conversations (#1284)', async () => {
    const waiting = {
      ...detailedConversation, status: 'awaiting_tool_approval', requireApproval: false,
      pendingToolCalls: [{ id: 'call-1', type: 'function', function: { name: 'send_email', arguments: '{}' } }],
    };
    const other = {
      ...detailedConversation, id: 'conversation-other', title: 'Other chat', status: 'completed', requireApproval: true,
    };
    mockListConversations.mockResolvedValue([waiting, { ...conversationSummary, id: 'conversation-other', title: 'Other chat' }]);
    mockGetConversation.mockImplementation(async (id: string) => (id === 'conversation-other' ? other : waiting));

    const view = render(<Chat />);
    try {
      expect(await screen.findByTestId('approval-card')).toHaveTextContent('send_email');
      expect(approvalBox()).not.toBeChecked();

      fireEvent.click(await screen.findByTestId('open-conversation-other'));
      expect(screen.queryByTestId('approval-card')).not.toBeInTheDocument();
      await waitFor(() => expect(mockGetConversation).toHaveBeenCalledWith('conversation-other', expect.anything()));
      await waitFor(() => expect(approvalBox()).toBeChecked());
      expect(screen.queryByTestId('approval-card')).not.toBeInTheDocument();
    } finally { view.unmount(); }
  });

  describe('while the chat on screen is read again', () => {
    const answered = {
      ...detailedConversation,
      messages: [...detailedConversation.messages, { id: 'message-guest', role: 'assistant', content: 'Ship on Tuesday', timestamp: 2 }],
    };
    const other = {
      ...detailedConversation, id: 'conversation-other', title: 'Other chat',
      messages: [{ id: 'message-other', role: 'user', content: 'Something else', timestamp: 1 }],
    };
    const lastText = () => screen.getByTestId('last-message-text');
    const loading = () => screen.queryByText(translate('en', 'chat.page.loadingChat'));
    const moveOn = () => act(async () => { fireEvent.click(screen.getByTestId('second-opinion-moved-on')); });
    const open = (id: string) => act(async () => { fireEvent.click(screen.getByTestId(`open-${id}`)); });
    const held = () => {
      let answer!: (value: unknown) => void;
      return { promise: new Promise((resolve) => { answer = resolve; }), answer: (value: unknown) => act(async () => answer(value)) };
    };
    const show = async (last = 'Help me plan it') => {
      mockListConversations.mockResolvedValue([conversationSummary, { ...conversationSummary, id: 'conversation-other', title: 'Other chat' }]);
      const view = render(<Chat />);
      await waitFor(() => expect(lastText()).toHaveTextContent(last));
      await screen.findByTestId('open-conversation-other');
      return view;
    };

    it('keeps the messages on screen and then shows the new ones', async () => {
      const view = await show();
      try {
        const before = lastText();
        const read = held();
        mockGetConversation.mockReturnValueOnce(read.promise);
        const reads = mockGetConversation.mock.calls.length;
        await moveOn();
        expect(mockGetConversation).toHaveBeenCalledTimes(reads + 1);

        expect(loading()).not.toBeInTheDocument();
        expect(lastText()).toBe(before);
        expect(before).toHaveTextContent('Help me plan it');

        await read.answer(answered);
        expect(lastText()).toBe(before);
        expect(before).toHaveTextContent('Ship on Tuesday');
      } finally { view.unmount(); }
    });

    it('shows nothing of the old chat while another one opens, and drops a late answer for the old one', async () => {
      const view = await show();
      try {
        const late = held();
        const latest = held();
        const opening = held();
        mockGetConversation.mockImplementation((id: string) => (id === 'conversation-other' ? opening.promise : latest.promise));
        mockGetConversation.mockReturnValueOnce(late.promise);
        await moveOn();
        await moveOn();
        await open('conversation-other');

        expect(loading()).toBeInTheDocument();
        expect(screen.queryByTestId('last-message-text')).not.toBeInTheDocument();

        await late.answer(answered);
        expect(loading()).toBeInTheDocument();
        expect(screen.queryByTestId('last-message-text')).not.toBeInTheDocument();

        await opening.answer(other);
        expect(loading()).not.toBeInTheDocument();
        expect(lastText()).toHaveTextContent('Something else');

        await latest.answer({ ...answered, id: 'conversation-current' });
        expect(lastText()).toHaveTextContent('Something else');
        expect(screen.getByTestId('rendered-message-count')).toHaveTextContent('1');
      } finally { view.unmount(); }
    });

    describe('a disabled message stays disabled and is named when guests are asked', () => {
      const SECRET = 'Zebrafalcon is our budget';
      const secret = { id: 'message-secret', role: 'user', content: SECRET, timestamp: 1 };
      const chatWith = (...messages: unknown[]) => ({ ...detailedConversation, messages });
      const usual = detailedConversation.messages[0];
      const marked = () => screen.queryAllByTestId('disabled-message').map((row) => row.textContent);
      const press = (words: string) => act(async () => { fireEvent.click(screen.getByText(words, { selector: 'button' })); });
      let asked: jest.SpyInstance;
      /** The ids the guests' request names as left out. */
      const leftOut = async () => {
        asked.mockClear();
        await act(async () => { fireEvent.click(screen.getByTestId('ask-guest')); });
        expect(asked).toHaveBeenCalledTimes(1);
        return asked.mock.calls[0][0].leftOutMessageIds;
      };
      const start = async (read = chatWith(secret, usual)) => {
        mockGetConversation.mockResolvedValue(read);
        const view = await show(String((read.messages.at(-1) as { content: string }).content));
        await waitFor(() => expect(screen.getByText(SECRET, { selector: 'button' })).toBeInTheDocument());
        return view;
      };
      beforeEach(() => { asked = jest.spyOn(meetingsService, 'startConsult').mockResolvedValue({} as never); });
      afterEach(() => { asked.mockRestore(); });

      it('names nothing when nothing is disabled, and only what still is', async () => {
        const view = await start();
        try {
          expect(await leftOut()).toBeUndefined();
          await press(SECRET);
          expect(await leftOut()).toEqual(['message-secret']);
          await press(SECRET);
          expect(await leftOut()).toBeUndefined();
        } finally { view.unmount(); }
      });

      it('after the chat was read again, also when it was disabled while that read was under way', async () => {
        const view = await start();
        try {
          await press(SECRET);
          await moveOn();
          expect(marked()).toEqual([SECRET]);

          const read = held();
          mockGetConversation.mockReturnValueOnce(read.promise);
          await moveOn();
          await press('Help me plan it');
          await read.answer(chatWith(secret, usual));
          expect(marked()).toEqual([SECRET, 'Help me plan it']);
          expect(await leftOut()).toEqual(['message-secret', 'message-user']);
        } finally { view.unmount(); }
      });

      it('when the same message comes back under another id', async () => {
        const view = await start();
        try {
          await press(SECRET);
          mockGetConversation.mockResolvedValue(chatWith({ ...secret, id: 'made-up-again' }, usual));
          await moveOn();
          expect(marked()).toEqual([SECRET]);
          expect(await leftOut()).toEqual(['made-up-again']);

          await press(SECRET);
          mockGetConversation.mockResolvedValue(chatWith({ ...secret, id: 'and-once-more' }, usual));
          await moveOn();
          expect(marked()).toEqual([]);
          expect(await leftOut()).toBeUndefined();
        } finally { view.unmount(); }
      });

      it('but a message that is gone from the chat is not named', async () => {
        const view = await start();
        try {
          await press(SECRET);
          mockGetConversation.mockResolvedValue(chatWith(usual));
          await moveOn();
          expect(marked()).toEqual([]);
          expect(await leftOut()).toBeUndefined();
        } finally { view.unmount(); }
      });

      it('with the steps the page draws on it, which only have tool calls', async () => {
        const calls = (id: string, name: string) => ({ id, role: 'assistant', content: '', timestamp: 2, tool_calls: [{ id: `call-${id}`, type: 'function', function: { name, arguments: '{}' } }] });
        const view = await start(chatWith(usual, { ...secret, role: 'assistant' }, calls('step-1', 'open_payroll'), calls('step-2', 'read_file'),
          { ...usual, id: 'next-question', content: 'And now?' }, calls('step-3', 'search'), usual));
        try {
          await press(SECRET);
          expect(marked()).toEqual([SECRET]);
          expect(await leftOut()).toEqual(['message-secret', 'step-1', 'step-2']);

          await press(SECRET);
          expect(await leftOut()).toBeUndefined();

          // With many steps the page draws only the newest messages: a later step is then the row with everybody's tools.
          const steps = Array.from({ length: 30 }, (_, index) => `step-${index + 1}`);
          mockGetConversation.mockResolvedValue(chatWith(usual, { ...secret, role: 'assistant' }, ...steps.flatMap((id) => [
            calls(id, `tool_${id}`), { id: `result-${id}`, role: 'tool', tool_call_id: `call-${id}`, content: 'ok', timestamp: 2 },
          ])));
          await moveOn();
          const rows = screen.getAllByTestId('usual-message');
          expect(rows).toHaveLength(62);
          await act(async () => { fireEvent.click(rows[10]); });
          expect(marked()).toEqual(['']);
          const ids = await leftOut();
          expect(ids).toHaveLength(31);
          expect(new Set(ids)).toEqual(new Set(['message-secret', ...steps]));
        } finally { view.unmount(); }
      });

      it('also while the debugger has replaced the messages and the label is gone', async () => {
        const view = await start();
        try {
          mockSubscribeToEvents.mockImplementation((_id: string, stream: EventStreamHandlers) => {
            queueMicrotask(() => stream.onOpen?.());
            return { close: jest.fn() };
          });
          jest.mocked(flowService.getFlow).mockResolvedValueOnce({ id: 'flow-research', name: 'Research Agent', nodes: [], edges: [] });
          await press(SECRET);
          mockStartCompletion.mockResolvedValue({
            id: 'paused', status: 'paused_debug', conversation_id: 'conversation-current', choices: [],
            debugState: { conversationId: 'conversation-current', messages: [secret, usual, { ...usual, id: 'message-paused', content: 'Paused here' }], updatedAt: 9 },
          });
          fireEvent.change(screen.getByLabelText('Composer draft'), { target: { value: 'Step by step' } });
          await act(async () => { fireEvent.click(screen.getByTestId('send-draft')); });
          await screen.findByText('Paused here', { selector: 'button' });
          expect(marked()).toEqual([]);
          expect(await leftOut()).toEqual(['message-secret']);
        } finally { view.unmount(); }
      });

      it('when a new message pushes it out of the newest 200', async () => {
        const many = Array.from({ length: 200 }, (_, index) => ({ ...usual, id: `line-${index}`, content: `Line ${index}`, timestamp: 2 + index }));
        const cut = (messages: unknown[]) => ({ ...chatWith(...messages), transcriptWindow: { truncated: true, loadedCount: 200, totalCount: 300, source: 'durable-log' } });
        const view = await start(cut([secret, ...many.slice(0, 199)]));
        try {
          await press(SECRET);
          mockGetConversation.mockResolvedValue(cut(many));
          await moveOn();
          expect(marked()).toEqual([SECRET]);
          expect(screen.getAllByTestId('usual-message')).toHaveLength(200);
          expect(await leftOut()).toEqual(['message-secret']);

          // A newer message with the same words does not take its place: the old one is still in the saved chat.
          mockGetConversation.mockResolvedValue(cut([...many.slice(1), { ...secret, id: 'message-same-words', timestamp: 500 }]));
          await moveOn();
          expect(await leftOut()).toEqual(['message-secret', 'message-same-words']);
        } finally { view.unmount(); }
      });

      it('when it is older than the newest messages a read brings', async () => {
        const view = await start();
        try {
          await press(SECRET);
          mockGetConversation.mockResolvedValue({ ...chatWith(usual), transcriptWindow: { truncated: true, loadedCount: 1, totalCount: 2, source: 'durable-log' } });
          await moveOn();
          await moveOn();
          expect(marked()).toEqual([SECRET]);
          expect(await leftOut()).toEqual(['message-secret']);
        } finally { view.unmount(); }
      });

      it('after a read that failed', async () => {
        const view = await start();
        try {
          await press(SECRET);
          mockGetConversation.mockRejectedValueOnce(new TypeError('Failed to fetch'));
          await moveOn();
          expect(screen.queryByTestId('last-message-text')).not.toBeInTheDocument();
          asked.mockClear();
          mockAskRefused.mockClear();
          await act(async () => { fireEvent.click(screen.getByTestId('ask-guest')); });
          expect(asked).not.toHaveBeenCalled();
          expect(mockAskRefused).toHaveBeenCalledWith(new Error(translate('en', 'chat.consult.chatNotLoaded')));

          await moveOn();
          expect(marked()).toEqual([SECRET]);
          expect(await leftOut()).toEqual(['message-secret']);
        } finally { view.unmount(); }
      });

      it('after the person looked at another chat, whose own messages are not touched', async () => {
        const view = await start();
        try {
          await press(SECRET);
          mockGetConversation.mockImplementation(async (id: string) => (id === 'conversation-other'
            ? { ...other, messages: [{ ...secret, id: 'message-same-words' }] } : chatWith(secret, usual)));
          await open('conversation-other');
          expect(screen.getByText(SECRET, { selector: 'button' })).toBeInTheDocument();
          expect(marked()).toEqual([]);
          expect(await leftOut()).toBeUndefined();
          await open('conversation-current');
          expect(marked()).toEqual([SECRET]);
          expect(await leftOut()).toEqual(['message-secret']);
        } finally { view.unmount(); }
      });

      it('a message just sent and an answer just streamed, through the end of the run', async () => {
        const view = await start();
        try {
          mockSubscribeToEvents.mockImplementation((_id: string, stream: EventStreamHandlers) => {
            queueMicrotask(() => stream.onOpen?.());
            return { close: jest.fn() };
          });
          jest.mocked(flowService.getFlow).mockResolvedValueOnce({ id: 'flow-research', name: 'Research Agent', nodes: [], edges: [] });
          const run = held();
          mockStartCompletion.mockReturnValue(run.promise);
          fireEvent.change(screen.getByLabelText('Composer draft'), { target: { value: 'My salary is secret' } });
          await act(async () => { fireEvent.click(screen.getByTestId('send-draft')); });
          await waitFor(() => expect(mockStartCompletion).toHaveBeenCalled());
          const sent = mockStartCompletion.mock.calls[0][0].messages.at(-1);
          expect(sent.content).toBe('My salary is secret');
          const handlers = mockSubscribeToEvents.mock.calls.at(-1)![1] as EventStreamHandlers;
          act(() => handlers.onEvent({
            type: 'model:delta', conversationId: 'conversation-current', messageId: 'answer-1', seq: 1, timestamp: 3, delta: 'So it is 5000',
          } as never));
          await screen.findByText('So it is 5000', { selector: 'button' });
          await press('My salary is secret');
          await press('So it is 5000');
          // The run writes the finished answer once more under the same id.
          act(() => handlers.onEvent({
            type: 'message', conversationId: 'conversation-current', seq: 2, timestamp: 4,
            message: { id: 'answer-1', role: 'assistant', content: 'So it is 5000', timestamp: 3 },
          } as never));
          expect(marked()).toEqual(['My salary is secret', 'So it is 5000']);

          mockGetConversation.mockResolvedValue(chatWith(secret, usual,
            { id: sent.id, role: 'user', content: 'My salary is secret', timestamp: 2 },
            { id: 'answer-1', role: 'assistant', content: 'So it is 5000', timestamp: 3 }));
          // The reply puts back the messages as they were sent; the read after it is still under way.
          const read = held();
          mockGetConversation.mockReturnValueOnce(read.promise);
          await run.answer({ id: 'done', status: 'completed', conversation_id: 'conversation-current', choices: [] });
          expect(marked()).toContain('My salary is secret');
          expect(await leftOut()).toContain(sent.id);
          await read.answer(await mockGetConversation());
          await moveOn();
          expect(marked()).toEqual(['My salary is secret', 'So it is 5000']);
          expect(await leftOut()).toEqual([sent.id, 'answer-1']);
        } finally { view.unmount(); }
      });
    });

    it('brings the chat back after a failed read, at the next good one or when it is opened again', async () => {
      const view = await show();
      const failed = translate('en', 'chat.page.detailsLoadFailed', { id: 'conversation-current' });
      try {
        mockGetConversation.mockImplementation(async (id: string) => (id === 'conversation-other' ? other : answered));

        mockGetConversation.mockRejectedValueOnce(new TypeError('Failed to fetch'));
        await moveOn();
        expect(await screen.findByText(failed)).toBeInTheDocument();
        expect(screen.queryByTestId('last-message-text')).not.toBeInTheDocument();
        await moveOn();
        expect(lastText()).toHaveTextContent('Ship on Tuesday');
        expect(screen.queryByText(failed)).not.toBeInTheDocument();

        mockGetConversation.mockRejectedValueOnce(new TypeError('Failed to fetch'));
        await moveOn();
        expect(await screen.findByText(failed)).toBeInTheDocument();
        await open('conversation-other');
        expect(lastText()).toHaveTextContent('Something else');
        await open('conversation-current');
        expect(lastText()).toHaveTextContent('Ship on Tuesday');
        expect(screen.queryByText(failed)).not.toBeInTheDocument();
      } finally { view.unmount(); }
    });
  });

  it('sends one answer for a double click and keeps the other calls of the batch on the card (#1284)', async () => {
    const waiting = {
      ...detailedConversation, status: 'awaiting_tool_approval',
      pendingToolCalls: [
        { id: 'call-1', type: 'function', function: { name: 'send_email', arguments: '{}' } },
        { id: 'call-2', type: 'function', function: { name: 'post_message', arguments: '{}' } },
      ],
    };
    mockListConversations.mockResolvedValue([waiting]);
    mockGetConversation.mockResolvedValue(waiting);
    const { chatService } = jest.requireMock('@/frontend/services/chat') as { chatService: { respondToToolCall: jest.Mock } };
    chatService.respondToToolCall.mockImplementation(() => new Promise(() => undefined));

    const view = render(<Chat />);
    try {
      const approve = await screen.findByRole('button', { name: 'Approve send_email' });
      fireEvent.click(approve);
      fireEvent.click(approve);
      // The answer goes out once the live stream is open.
      await waitFor(() => expect(mockSubscribeToEvents).toHaveBeenCalled());
      act(() => { (mockSubscribeToEvents.mock.calls.at(-1)![1] as EventStreamHandlers).onOpen?.(); });
      await waitFor(() => expect(chatService.respondToToolCall).toHaveBeenCalled());
      expect(chatService.respondToToolCall).toHaveBeenCalledTimes(1);
      expect(chatService.respondToToolCall).toHaveBeenCalledWith('conversation-current', 'approve', 'call-1');
      expect(screen.queryByRole('button', { name: 'Approve send_email' })).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Approve post_message' })).toBeInTheDocument();
    } finally {
      view.unmount();
      chatService.respondToToolCall.mockReset();
    }
  });

  it.each(SUPPORTED_LOCALES.map(({ code }) => code))('localizes a failed Persona input in %s without offering a new run', async locale => {
    const originalFetch = globalThis.fetch;
    const response = jest.fn(async () => ({ ok: false, status: 400, json: async () => ({ error: 'Raw English validation error' }) }));
    globalThis.fetch = response as unknown as typeof fetch;
    localStorage.setItem('flujo.locale', locale);
    mockListConversations.mockResolvedValue([pendingConversation]);
    mockGetConversation.mockResolvedValue(pendingConversation);
    const view = render(<I18nProvider><Chat /></I18nProvider>);
    try {
      const answer = await screen.findByRole('button', { name: 'Answer pending question' });
      if (locale === 'en') {
        await waitFor(() => expect(mockSubscribeToEvents).toHaveBeenCalled());
        const handlers = mockSubscribeToEvents.mock.calls[0][1] as EventStreamHandlers;
        act(() => handlers.onEvent({ type: 'error', conversationId: 'conversation-current', seq: 1, timestamp: 1,
          message: 'Previous run failure', error: { message: 'Previous normalized failure', code: 'PREVIOUS' } }));
        expect(screen.getByText('Previous normalized failure')).toBeInTheDocument();
      }
      fireEvent.click(answer);
      const guidance = translate(locale, 'chat.page.inputResponseFailed');
      expect(await screen.findByText(guidance)).toBeInTheDocument();
      expect(within(screen.getByRole('alert')).queryByRole('button', { name: translate(locale, 'chat.page.retry') })).not.toBeInTheDocument();
      expect(screen.queryByText('Raw English validation error')).not.toBeInTheDocument();
      expect(screen.queryByText('Previous normalized failure')).not.toBeInTheDocument();
      expect(screen.getByRole('alert')).toHaveAttribute('aria-atomic', 'true');
      expect(screen.getByRole('button', { name: 'Answer pending question' })).toBeInTheDocument();
      const detailReads = mockGetConversation.mock.calls.length;
      const nextLocale = locale === 'de' ? 'es' : 'de';
      fireEvent(window, new StorageEvent('storage', { key: 'flujo.locale', newValue: nextLocale }));
      expect(await screen.findByText(translate(nextLocale, 'chat.page.inputResponseFailed'))).toBeInTheDocument();
      expect(mockGetConversation).toHaveBeenCalledTimes(detailReads);
      expect(mockCreateConversation).not.toHaveBeenCalled();
      expect(mockStartCompletion).not.toHaveBeenCalled();
    } finally { view.unmount(); globalThis.fetch = originalFetch; localStorage.clear(); }
  });

  it.each([
    ['Answer pending question', 'question-answer', { questionId: 'pending-question', answers: [['Retained answer']] }, 'chat.page.inputResponseFailed'],
    ['Decline pending question', 'question-decline', { questionId: 'pending-question' }, 'chat.page.inputDeclineFailed'],
    ['Submit pending form', 'elicitation-submit', { elicitationId: 'pending-form', content: { note: 'Retained form' } }, 'chat.page.inputSubmitFailed'],
    ['Cancel pending form', 'elicitation-cancel', { elicitationId: 'pending-form' }, 'chat.page.inputCancelFailed'],
  ] as const)('retries %s through the current mailbox and clears the failure after success', async (name, action, payload, errorKey) => {
    const originalFetch = globalThis.fetch;
    let succeed = false;
    const responses: unknown[] = [];
    globalThis.fetch = jest.fn(async (url, init) => {
      if (String(url).includes('/respond')) responses.push(JSON.parse(String(init?.body)));
      return { ok: succeed, status: succeed ? 200 : 404, json: async () => ({ error: 'Stale input' }) } as Response;
    });
    mockListConversations.mockResolvedValue([pendingConversation]);
    mockGetConversation.mockResolvedValue(pendingConversation);
    const view = render(<Chat />);
    try {
      const control = await screen.findByRole('button', { name: String(name) });
      fireEvent.click(control);
      expect(await screen.findByText(translate('en', errorKey))).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument();
      succeed = true;
      const empty = { ...pendingConversation, pendingInputs: { nextSeq: 2, questions: [], elicitations: [] } };
      mockGetConversation.mockResolvedValue(empty);
      fireEvent.click(screen.getByRole('button', { name: String(name) }));
      await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
      await waitFor(() => expect(screen.queryByRole('button', { name: String(name) })).not.toBeInTheDocument());
      expect(responses).toEqual([{ action, ...payload as object }, { action, ...payload as object }]);
      expect(mockCreateConversation).not.toHaveBeenCalled();
      expect(mockStartCompletion).not.toHaveBeenCalled();
    } finally { view.unmount(); globalThis.fetch = originalFetch; }
  });

  it.each(['network', 'non-json'])('handles a %s response failure with usable guidance', async failure => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = jest.fn(async () => {
      if (failure === 'network') throw new TypeError('Failed to fetch');
      return { ok: false, status: 503, json: async () => { throw new SyntaxError('HTML response'); } } as unknown as Response;
    });
    mockListConversations.mockResolvedValue([pendingConversation]);
    mockGetConversation.mockResolvedValue(pendingConversation);
    const view = render(<Chat />);
    try {
      fireEvent.click(await screen.findByRole('button', { name: 'Answer pending question' }));
      expect(await screen.findByText(translate('en', 'chat.page.inputResponseFailed'))).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Answer pending question' })).toBeInTheDocument();
    } finally { view.unmount(); globalThis.fetch = originalFetch; }
  });

  it('exposes a fresh live alert for identical failures batched with their clear', async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = jest.fn(async () => ({ ok: false, json: async () => ({ error: 'Same failed response' }) } as Response));
    mockListConversations.mockResolvedValue([pendingConversation]);
    mockGetConversation.mockResolvedValue(pendingConversation);
    const view = render(<Chat />);
    try {
      const control = await screen.findByRole('button', { name: 'Answer pending question' });
      control.focus();
      await act(async () => { fireEvent.click(control); });
      const first = screen.getByRole('alert');
      await act(async () => { fireEvent.click(control); });
      expect(screen.getByRole('alert')).not.toBe(first);
      expect(screen.getByRole('alert')).toHaveTextContent(translate('en', 'chat.page.inputResponseFailed'));
      expect(document.activeElement).toBe(control);
      expect(mockStartCompletion).not.toHaveBeenCalled();
    } finally { view.unmount(); globalThis.fetch = originalFetch; }
  });

  describe('a chat with a model', () => {
    type StoredChat = Record<string, unknown> & { id: string };
    let stored: Map<string, StoredChat>;

    beforeEach(() => {
      stored = new Map([[detailedConversation.id, detailedConversation as unknown as StoredChat]]);
      mockGetConversation.mockImplementation(async (id: string) => ({ messages: [], ...stored.get(id) }));
      mockSynthesizeQuickChat.mockImplementation(async ({ conversationId }: { conversationId: string }) => ({
        flow: { id: `quickchat-${conversationId}`, name: 'Quick Chat', nodes: [], edges: [] },
      }));
      mockCreateConversation.mockImplementation(async ({ flowSnapshot: _setup, ...chat }: StoredChat) => {
        const created = { ...chat, status: 'completed', quickChatModelId: 'model-gpt5' };
        stored.set(chat.id, created);
        return created;
      });
      mockUpdateConversationQuickChatConfig.mockImplementation(async (id: string, update: Record<string, unknown>) => {
        const saved = { ...stored.get(id)!, ...update };
        stored.set(id, saved);
        return saved;
      });
    });

    const startWithModel = async () => {
      render(<Chat />);
      await waitFor(() => expect(screen.getByTestId('rendered-message-count')).toHaveTextContent('1'));
      expect(screen.queryByTestId('quickchat-model-controls')).not.toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'Choose GPT-5 Model' }));
      const controls = await screen.findByTestId('quickchat-model-controls');
      await waitFor(() => expect(controls).toHaveAttribute('data-model', 'model-gpt5'));
    };

    it('starts as a Quick Chat from the picker and changes its model and effort in place', async () => {
      await startWithModel();
      expect(mockSynthesizeQuickChat).toHaveBeenCalledWith(expect.objectContaining({ modelId: 'model-gpt5', servers: [] }));

      fireEvent.click(screen.getByRole('button', { name: 'Composer set high effort' }));
      await waitFor(() => expect(mockUpdateConversationQuickChatConfig).toHaveBeenCalledWith(
        expect.any(String), { modelOverrides: { reasoningEffort: 'high' } },
      ));
      expect(screen.getByTestId('quickchat-model-controls')).toHaveAttribute('data-effort', 'high');

      fireEvent.click(screen.getByRole('button', { name: 'Composer switch model' }));
      await waitFor(() => expect(mockUpdateConversationQuickChatConfig).toHaveBeenCalledWith(
        expect.any(String), { quickChatModelId: 'model-gemini' },
      ));
      expect(screen.getByTestId('target-selector')).toHaveAttribute('data-model', 'model-gemini');

      fireEvent.click(screen.getByRole('button', { name: 'Choose GPT-5 Model' }));
      await waitFor(() => expect(mockUpdateConversationQuickChatConfig).toHaveBeenCalledWith(
        expect.any(String), { quickChatModelId: 'model-gpt5' },
      ));
      expect(mockCreateConversation).toHaveBeenCalledTimes(1);
    });

    it('goes back to the saved setting and says so when a change cannot be saved', async () => {
      await startWithModel();
      mockUpdateConversationQuickChatConfig.mockRejectedValueOnce(new Error('disk full'));

      fireEvent.click(screen.getByRole('button', { name: 'Composer set high effort' }));

      expect(await screen.findByText(/disk full/)).toBeInTheDocument();
      expect(screen.getByTestId('quickchat-model-controls')).toHaveAttribute('data-effort', '');
      expect(screen.getByTestId('quickchat-model-controls')).toHaveAttribute('data-model', 'model-gpt5');
    });
  });
});
