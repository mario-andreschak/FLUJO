import React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { TextDecoder } from 'node:util';
import type { EventStreamHandlers } from '@/frontend/services/chat';
import type { MeetingDetailResponse } from '@/frontend/services/meetings';
import type { MeetingMotion, MeetingRecord, MeetingSummary } from '@/shared/types/meeting';
import { workspaceLocalStorageKey } from '@/frontend/utils/workspaceSelection';
import { translate } from '@/frontend/i18n/core';

const mockRouterPush = jest.fn((url: string) => {
  window.history.pushState({}, '', url);
});
const mockRouterReplace = jest.fn((url: string) => {
  window.history.replaceState({}, '', url);
});
const mockRouterBack = jest.fn();

jest.mock('react-markdown', () => ({
  __esModule: true,
  default: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
}));
jest.mock('remark-gfm', () => ({
  __esModule: true,
  default: () => undefined,
}));

jest.mock('next/navigation', () => ({
  useRouter: () => ({
    push: mockRouterPush,
    replace: mockRouterReplace,
    back: mockRouterBack,
  }),
  useSearchParams: () => new URLSearchParams(window.location.search),
}));

jest.mock('@mui/material', () => ({
  ...jest.requireActual('@mui/material'),
  useMediaQuery: () => false,
}));

let mockInitialConversationId: string | null = 'conv-a';

jest.mock('@/utils/storage', () => {
  const ReactActual = jest.requireActual<typeof import('react')>('react');
  const StorageKey = {
    CURRENT_CONVERSATION_ID: 'current-conversation-id',
    LAST_PICKED_FLOW_ID: 'last-picked-flow-id',
  };
  return {
    StorageKey,
    useLocalStorage: (key: string, initialValue: unknown) =>
      ReactActual.useState(
        key === StorageKey.CURRENT_CONVERSATION_ID ? mockInitialConversationId : initialValue,
      ),
  };
});

const mockLoadFlows = jest.fn();
const mockGetFlow = jest.fn();
const mockUpdateFlow = jest.fn();
const mockAddFlow = jest.fn();
const mockDeleteFlow = jest.fn();
const mockGenerateNameForFlow = jest.fn();

jest.mock('@/frontend/services/flow', () => ({
  flowService: {
    loadFlows: (...args: unknown[]) => mockLoadFlows(...args),
    getFlow: (...args: unknown[]) => mockGetFlow(...args),
    updateFlow: (...args: unknown[]) => mockUpdateFlow(...args),
    addFlow: (...args: unknown[]) => mockAddFlow(...args),
    deleteFlow: (...args: unknown[]) => mockDeleteFlow(...args),
    generateNameForFlow: (...args: unknown[]) => mockGenerateNameForFlow(...args),
    createStartNode: jest.fn(() => ({
      id: 'start',
      type: 'start',
      position: { x: 0, y: 0 },
      data: { label: 'Start', type: 'start' },
    })),
    createNode: jest.fn((type: string, position: { x: number; y: number }) => ({
      id: `${type}-new`,
      type,
      position,
      data: { label: `${type} node`, type, properties: { inputMode: 'full-history' } },
    })),
  },
}));

const mockListConversations = jest.fn();
const mockGetConversation = jest.fn();
const mockSubscribeToEvents = jest.fn();
const mockSubscribeToSidebarEvents = jest.fn();
const mockUpdateConversationFlow = jest.fn();
const mockUpdateConversationTitle = jest.fn();
const mockCreateConversation = jest.fn();
const mockDeleteConversation = jest.fn();
const mockDeleteConversations = jest.fn();
const mockDebugContinue = jest.fn();
const mockDebugStep = jest.fn();
const mockGetDebugState = jest.fn();
const mockAttachDebugger = jest.fn();
const mockDetachDebugger = jest.fn();
const mockSetBreakpoints = jest.fn();
const mockSynthesizeQuickChat = jest.fn();
const mockStartCompletion = jest.fn();

jest.mock('@/frontend/services/chat', () => {
  class ChatApiError extends Error {
    status: number;
    body: unknown;
    constructor(message: string, status = 500, body: unknown = null) {
      super(message);
      this.status = status;
      this.body = body;
    }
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
      subscribeToSidebarEvents: (...args: unknown[]) => mockSubscribeToSidebarEvents(...args),
      subscribeToEvents: (...args: unknown[]) => mockSubscribeToEvents(...args),
      updateConversationFlow: (...args: unknown[]) => mockUpdateConversationFlow(...args),
      updateConversationQuickChatConfig: jest.fn(async () => ({})),
      updateConversationApproval: jest.fn(async () => ({})),
      updateConversationTitle: (...args: unknown[]) => mockUpdateConversationTitle(...args),
      createConversation: (...args: unknown[]) => mockCreateConversation(...args),
      updateConversationPersonaTarget: jest.fn(),
      deleteConversation: (...args: unknown[]) => mockDeleteConversation(...args),
      deleteConversations: (...args: unknown[]) => mockDeleteConversations(...args),
      cancel: jest.fn(async () => undefined),
      injectMessage: jest.fn(async () => ({ delivered: false })),
      respondToToolCall: jest.fn(),
      debugContinue: (...args: unknown[]) => mockDebugContinue(...args),
      debugStep: (...args: unknown[]) => mockDebugStep(...args),
      getDebugState: (...args: unknown[]) => mockGetDebugState(...args),
      attachDebugger: (...args: unknown[]) => mockAttachDebugger(...args),
      detachDebugger: (...args: unknown[]) => mockDetachDebugger(...args),
      setBreakpoints: (...args: unknown[]) => mockSetBreakpoints(...args),
      synthesizeQuickChat: (...args: unknown[]) => mockSynthesizeQuickChat(...args),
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
    chat = { completions: { create: (...args: unknown[]) => mockStartCompletion(...args) } };
  }
  return { __esModule: true, default: OpenAI, OpenAIError, APIError };
});

const mockLoadModels = jest.fn();
jest.mock('@/frontend/services/model', () => ({
  modelService: {
    loadModels: (...args: unknown[]) => mockLoadModels(...args),
  },
}));

const mockLoadServerConfigs = jest.fn();
jest.mock('@/frontend/services/mcp', () => ({
  mcpService: {
    loadServerConfigs: (...args: unknown[]) => mockLoadServerConfigs(...args),
  },
}));

const mockMeetingsList = jest.fn();
const mockMeetingsGet = jest.fn();
const mockMeetingsCreate = jest.fn();
const mockMeetingsStart = jest.fn();
const mockMeetingsResume = jest.fn();
const mockMeetingsCancel = jest.fn();
const mockMeetingsSubscribe = jest.fn();

jest.mock('@/frontend/services/meetings', () => ({
  meetingsService: {
    list: (...args: unknown[]) => mockMeetingsList(...args),
    get: (...args: unknown[]) => mockMeetingsGet(...args),
    create: (...args: unknown[]) => mockMeetingsCreate(...args),
    start: (...args: unknown[]) => mockMeetingsStart(...args),
    resume: (...args: unknown[]) => mockMeetingsResume(...args),
    cancel: (...args: unknown[]) => mockMeetingsCancel(...args),
    addPrivateNote: jest.fn(),
    steer: jest.fn(),
    subscribe: (...args: unknown[]) => mockMeetingsSubscribe(...args),
  },
}));

const mockAskFlujoContext = {
  open: false,
  openDock: jest.fn(),
  closeDock: jest.fn(),
  toggleDock: jest.fn(),
  getPageContext: jest.fn(() => ({
    scopeId: 'page:test',
    pageType: 'flows',
    route: '/flows',
    title: 'Agents',
    identifiers: {},
    data: {},
    capabilities: { highlightTargets: [], editableTargets: [], notes: [] },
  })),
  applyPageAction: jest.fn(async () => ({ success: true, message: 'Highlighted target.' })),
  registerPage: jest.fn(() => jest.fn()),
};

jest.mock('@/frontend/contexts/AskFlujoContext', () => ({
  useAskFlujo: () => mockAskFlujoContext,
  useAskFlujoPage: jest.fn(() => null),
}));

jest.mock('@/frontend/contexts/StorageContext', () => ({
  useStorage: () => ({ settings: { modelAccess: { quickChat: true } } }),
}));

jest.mock('@/utils/logger', () => ({
  createLogger: () => ({
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    verbose: jest.fn(),
  }),
}));

jest.mock('@/frontend/components/Chat/FlowSelector', () => ({ __esModule: true, default: () => null }));
jest.mock('@/frontend/components/Chat/ChatTargetSelector', () => ({
  __esModule: true,
  default: ({
    disabled,
    selectedFlowId,
    onSelectFlow,
  }: {
    disabled?: boolean;
    selectedFlowId?: string | null;
    onSelectFlow: (flowId: string) => void;
  }) => (
    <div
      data-testid="target-selector"
      data-disabled={String(Boolean(disabled))}
      data-flow={selectedFlowId ?? ''}
    >
      <button type="button" disabled={disabled} onClick={() => onSelectFlow('flow-writing')}>
        Switch to Writing Agent
      </button>
    </div>
  ),
}));
jest.mock('@/frontend/components/Chat/McpAppFrame', () => ({
  MAX_MCP_APP_CONTEXT_BYTES: 1_000_000,
  jsonUtf8ByteLength: () => 0,
}));
jest.mock('@/frontend/components/Chat/ChatHistory', () => ({
  __esModule: true,
  default: ({
    conversations,
    onSelectConversation,
    onDeleteConversation,
    onBulkDelete,
  }: {
    conversations?: Array<{ id: string; title: string }>;
    onSelectConversation?: (id: string) => void;
    onDeleteConversation?: (id: string) => void;
    onBulkDelete?: (ids: string[]) => void;
  }) => (
    <div data-testid="chat-sidebar">
      {conversations?.map((conv) => (
        <div key={conv.id}>
          <button
            type="button"
            data-testid={`select-${conv.id}`}
            onClick={() => onSelectConversation?.(conv.id)}
          >
            {conv.title}
          </button>
          <button
            type="button"
            data-testid={`delete-${conv.id}`}
            onClick={() => onDeleteConversation?.(conv.id)}
          >
            {`Delete ${conv.id}`}
          </button>
        </div>
      ))}
      <button
        type="button"
        data-testid="bulk-delete-all"
        onClick={() => onBulkDelete?.((conversations ?? []).map((c) => c.id))}
      >
        Bulk delete all
      </button>
    </div>
  ),
}));
jest.mock('@/frontend/components/Chat/ChatMessages', () => ({
  __esModule: true,
  ToolCallTimeline: () => null,
  default: ({
    messages,
    editingMessageId,
    onBeginEditMessage,
    onSplitConversation,
  }: {
    messages?: Array<{ id: string; content?: unknown }>;
    editingMessageId?: string | null;
    onBeginEditMessage?: (messageId: string) => void;
    onSplitConversation?: (messageId: string) => void;
  }) => (
    <div data-testid="chat-messages" data-editing-id={editingMessageId ?? ''}>
      {messages?.map((msg) => (
        <div key={msg.id}>
          <span>{String(msg.content ?? '')}</span>
          <button type="button" onClick={() => onBeginEditMessage?.(msg.id)}>
            {`Edit ${msg.id}`}
          </button>
          <button type="button" onClick={() => onSplitConversation?.(msg.id)}>
            {`Split ${msg.id}`}
          </button>
        </div>
      ))}
    </div>
  ),
}));
jest.mock('@/frontend/components/Chat/ChatInput', () => ({
  __esModule: true,
  default: ({
    disabled,
    debuggerOpen,
    onToggleDebugger,
    onSendMessage,
    editing,
    modelControl,
  }: {
    disabled?: boolean;
    debuggerOpen?: boolean;
    onToggleDebugger?: () => void;
    onSendMessage: (content: string) => void;
    editing?: { messageId: string; content: string } | null;
    modelControl?: React.ReactNode;
  }) => (
    <div
      data-testid="chat-input"
      data-disabled={String(Boolean(disabled))}
      data-editing={editing?.messageId ?? ''}
    >
      <button type="button" onClick={onToggleDebugger}>
        {debuggerOpen ? 'Close the debugger' : 'Debugger'}
      </button>
      <button type="button" disabled={disabled} onClick={() => onSendMessage('Hello from composer')}>
        Send message
      </button>
      {modelControl}
    </div>
  ),
}));
jest.mock('@/frontend/components/Chat/QuickChatModelControls', () => ({
  __esModule: true,
  default: ({ disabled }: { disabled?: boolean }) => (
    <div data-testid="quickchat-controls" data-disabled={String(Boolean(disabled))} />
  ),
}));
jest.mock('@/frontend/components/Chat/DebuggerCanvas', () => ({
  __esModule: true,
  default: ({
    conversationId,
    onStep,
    onContinue,
    onToggleBreakpoint,
    onClose,
  }: {
    conversationId: string;
    onStep: () => void;
    onContinue: () => void;
    onToggleBreakpoint: (nodeId: string) => void;
    onClose: () => void;
  }) => (
    <div data-testid="debugger-canvas" data-conversation-id={conversationId}>
      <button type="button" onClick={onStep}>Step next</button>
      <button type="button" onClick={onContinue}>Continue</button>
      <button type="button" onClick={() => onToggleBreakpoint('node-1')}>Toggle breakpoint</button>
      <button type="button" onClick={onClose}>Detach debugger</button>
    </div>
  ),
}));
jest.mock('@/frontend/components/Chat/DebuggerPendingPanel', () => ({
  __esModule: true,
  default: ({ mode }: { mode: string }) => <div data-testid="debugger-pending">{mode}</div>,
}));
jest.mock('@/frontend/components/Chat/DevCanvasDock', () => ({ __esModule: true, default: () => null }));
jest.mock('@/frontend/components/Chat/LiveRunIndicator', () => ({ __esModule: true, default: () => null }));
jest.mock('@/frontend/components/Chat/TodoDock', () => ({
  __esModule: true,
  default: ({ todos }: { todos: Array<{ content: string }> }) => (
    <div data-testid="todo-dock">{todos.map((item) => item.content).join(',')}</div>
  ),
}));
jest.mock('@/frontend/components/Chat/ConversationStats', () => ({ __esModule: true, default: () => null }));
jest.mock('@/frontend/components/Chat/QuickChatDialog', () => ({ __esModule: true, default: () => null }));
jest.mock('@/frontend/components/Chat/ExecutedFlowPanel', () => ({
  __esModule: true,
  default: ({ executedNodeIds }: { executedNodeIds: Set<string> }) => (
    <div data-testid="executed-nodes">{[...executedNodeIds].join(',')}</div>
  ),
}));
jest.mock('@/frontend/components/shared/Spinner', () => ({ __esModule: true, default: () => null }));

jest.mock('@xyflow/react', () => ({
  ...jest.requireActual('@xyflow/react'),
  ReactFlowProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  applyNodeChanges: jest.fn((_changes: unknown, nodes: unknown) => nodes),
  applyEdgeChanges: jest.fn((_changes: unknown, edges: unknown) => edges),
}));
jest.mock('@/frontend/components/Flow/FlowManager/FlowBuilder/Canvas', () => ({
  Canvas: ({ nodes, edges }: { nodes: unknown[]; edges: unknown[] }) => (
    <div data-testid="flow-canvas">{`${nodes.length}:${edges.length}`}</div>
  ),
}));
jest.mock('@/frontend/components/Flow/FlowManager/FlowBuilder/NodePalette', () => ({
  NodePalette: ({ onAddNode }: { onAddNode: (type: string) => void }) => (
    <button type="button" onClick={() => onAddNode('process')}>Palette Process</button>
  ),
}));
jest.mock('@/frontend/components/Flow/FlowManager/FlowBuilder/FlowValidationButton', () => ({
  FlowValidationButton: () => <button type="button">Check Flow</button>,
}));
jest.mock('@/frontend/components/Flow/FlowManager/FlowBuilder/FlowAssistanceDialog', () => ({
  __esModule: true,
  default: () => null,
}));
jest.mock('@/frontend/components/Flow/FlowManager/FlowBuilder/Modals/ProcessNodePropertiesModal', () => () => null);
jest.mock('@/frontend/components/Flow/FlowManager/FlowBuilder/Modals/MCPNodePropertiesModal', () => () => null);
jest.mock('@/frontend/components/Flow/FlowManager/FlowBuilder/Modals/StartNodePropertiesModal', () => () => null);
jest.mock('@/frontend/components/Flow/FlowManager/FlowBuilder/Modals/FinishNodePropertiesModal', () => () => null);
jest.mock('@/frontend/components/Flow/FlowManager/FlowBuilder/Modals/EdgePropertiesModal', () => () => null);
jest.mock('@/frontend/components/Flow/FlowManager/FlowBuilder/Modals/SubflowNodePropertiesModal', () => () => null);
jest.mock('@/frontend/components/Flow/FlowManager/FlowBuilder/Modals/ResourceNodePropertiesModal', () => () => null);
jest.mock('@/frontend/components/Flow/FlowManager/FlowBuilder/Modals/SignalNodePropertiesModal', () => () => null);
jest.mock('@/frontend/components/Flow/FlowManager/FlowBuilder/Modals/StaticNodePropertiesModal', () => () => null);
jest.mock('@/frontend/components/Flow/FlowManager/FlowBuilder/Modals/HumanNodePropertiesModal', () => () => null);
jest.mock('@/frontend/components/Flow/FlowManager/FlowBuilder/Modals/TriggerNodePropertiesModal', () => () => null);
jest.mock('@/frontend/components/Flow/FlowManager/FlowBuilder/Modals/NodeTechnicalDetailsModal', () => () => null);
jest.mock('@/frontend/components/Flow/FlowManager/FlowBuilder/Modals/ConvertProcessToSubflowDialog', () => () => null);
jest.mock('@/frontend/components/Flow/FlowManager/FlowBuilder/Modals/FlowVersionHistoryDialog', () => ({
  __esModule: true,
  default: () => null,
}));
jest.mock('@/frontend/components/Flow/FlowManager/ImproveFlowDialog', () => ({
  __esModule: true,
  default: () => null,
}));
jest.mock('@/frontend/components/Flow/FlowManager/GenerateFlowDialog', () => ({
  __esModule: true,
  default: () => null,
}));
jest.mock('@/frontend/components/Meetings/MeetingControlRail', () => ({
  __esModule: true,
  default: ({
    meeting,
    onProposeMotion,
  }: {
    meeting: MeetingRecord;
    onProposeMotion: (motion: MeetingMotion) => void;
  }) => (
    <button
      type="button"
      onClick={() =>
        onProposeMotion({
          id: `motion-${meeting.id}`,
          title: `Human motion for ${meeting.title}`,
          proposedByParticipantId: 'human',
          status: 'open',
          votes: [],
          createdAt: 100,
        } as unknown as MeetingMotion)
      }
    >
      Propose human motion
    </button>
  ),
}));
jest.mock('@/frontend/components/Meetings/MeetingMotions', () => ({
  __esModule: true,
  default: ({ motions }: { motions: Array<{ id: string; title: string }> }) => (
    <div data-testid="meeting-motions">{motions.map((m) => m.title).join('|')}</div>
  ),
}));
jest.mock('@/frontend/components/Meetings/MeetingTranscript', () => ({
  __esModule: true,
  default: () => <div data-testid="meeting-transcript" />,
}));
jest.mock('@/frontend/components/Meetings/MeetingWizard', () => ({
  __esModule: true,
  default: ({
    open,
    initialInput,
    onSubmit,
  }: {
    open: boolean;
    initialInput: unknown;
    onSubmit: (input: unknown) => void;
  }) => (open ? (
    <div data-testid="meeting-wizard">
      <button type="button" onClick={() => onSubmit(initialInput)}>
        Submit follow-up wizard
      </button>
    </div>
  ) : null),
}));

import Chat from '@/frontend/components/Chat';
import { FlowBuilder } from '@/frontend/components/Flow/FlowManager/FlowBuilder';
import FlowsPage from '@/app/flows/page';
import MeetingsManager from '@/frontend/components/Meetings';
import AskFlujoDock from '@/frontend/components/AskFlujo/AskFlujoDock';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const baseFlows = [
  {
    id: 'flow-research',
    name: 'Research Agent',
    nodes: [
      { id: 'start', type: 'start', position: { x: 0, y: 0 }, data: { label: 'Start', type: 'start' } },
    ],
    edges: [],
  },
  {
    id: 'flow-writing',
    name: 'Writing Agent',
    nodes: [
      { id: 'start', type: 'start', position: { x: 0, y: 0 }, data: { label: 'Start', type: 'start' } },
    ],
    edges: [],
  },
];

function makeMeetingRecord(id: string, title: string, status: MeetingRecord['status'] = 'completed'): MeetingRecord {
  return {
    id,
    title,
    openingPrompt: `Brief for ${title}`,
    status,
    phase: 'discussion',
    roundNumber: 1,
    createdAt: 10,
    updatedAt: 20,
    participants: [
      {
        id: 'p-1',
        name: 'Analyst',
        flowId: 'flow-research',
        conversationId: `conv-${id}`,
        role: 'participant',
      },
    ],
    moderatorParticipantId: 'p-1',
    motions: [],
    policy: {
      maxRounds: 3,
      concurrencyLimit: 2,
      moderatorMode: 'round_robin',
      finishThreshold: 'majority',
    },
  } as unknown as MeetingRecord;
}

describe('Swarm UI bug fixes (#9.1 - #9.7)', () => {
  beforeEach(() => {
    Object.defineProperty(globalThis, 'TextDecoder', { value: TextDecoder, configurable: true });
    Object.defineProperty(HTMLElement.prototype, 'scrollTo', { configurable: true, value: jest.fn() });
    Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: jest.fn() });
    window.localStorage.clear();
    window.history.replaceState({}, '', '/chat');

    mockInitialConversationId = 'conv-a';
    mockAskFlujoContext.open = false;
    mockAskFlujoContext.applyPageAction.mockClear();

    mockRouterPush.mockClear();
    mockRouterReplace.mockClear();
    mockRouterBack.mockClear();

    mockLoadFlows.mockReset().mockResolvedValue(baseFlows);
    mockGetFlow.mockReset().mockImplementation(async (id: string) =>
      baseFlows.find((flow) => flow.id === id) ?? baseFlows[0],
    );
    mockUpdateFlow.mockReset().mockResolvedValue({ success: true });
    mockAddFlow.mockReset().mockResolvedValue({ success: true });
    mockDeleteFlow.mockReset().mockResolvedValue({ success: true });
    mockGenerateNameForFlow.mockReset().mockResolvedValue({ name: 'Generated Name' });

    mockListConversations.mockReset().mockResolvedValue([]);
    mockGetConversation.mockReset();
    mockSubscribeToSidebarEvents.mockReset().mockImplementation(() => ({ close: jest.fn() }));
    mockSubscribeToEvents.mockReset().mockImplementation((_id: string, handlers: EventStreamHandlers) => {
      queueMicrotask(() => handlers.onOpen?.());
      return { close: jest.fn() };
    });
    mockUpdateConversationFlow.mockReset();
    mockUpdateConversationTitle.mockReset();
    mockCreateConversation.mockReset();
    mockDeleteConversation.mockReset().mockResolvedValue(undefined);
    mockDeleteConversations.mockReset().mockResolvedValue({ deleted: 1, errors: 0 });
    mockDebugContinue.mockReset();
    mockDebugStep.mockReset();
    mockGetDebugState.mockReset().mockResolvedValue(null);
    mockAttachDebugger.mockReset().mockResolvedValue(undefined);
    mockDetachDebugger.mockReset().mockResolvedValue({ paused: false });
    mockSetBreakpoints.mockReset().mockResolvedValue(undefined);
    mockSynthesizeQuickChat.mockReset();
    mockStartCompletion.mockReset();

    mockLoadModels.mockReset().mockResolvedValue([
      { id: 'model-alpha', name: 'Alpha AI', displayName: 'Alpha AI', supportsTools: true, favorite: true },
      { id: 'model-beta', name: 'Beta AI', displayName: 'Beta AI', supportsTools: true, favorite: false },
    ]);
    mockLoadServerConfigs.mockReset().mockResolvedValue([]);

    mockMeetingsList.mockReset().mockResolvedValue([]);
    mockMeetingsGet.mockReset();
    mockMeetingsCreate.mockReset();
    mockMeetingsStart.mockReset();
    mockMeetingsResume.mockReset();
    mockMeetingsCancel.mockReset();
    mockMeetingsSubscribe.mockReset().mockImplementation(() => ({ close: jest.fn() }));
  });

  describe('#9.1 per-conversation debugger isolation and paused_debug rehydration', () => {
    it('isolates paused debugger state from other conversations and rehydrates on switch-back', async () => {
      const convASummary = {
        id: 'conv-a',
        title: 'Debug Chat A',
        flowId: 'flow-research',
        createdAt: 1,
        updatedAt: 5,
        lastUserMessageAt: 5,
        status: 'completed' as const,
      };
      const convBSummary = {
        id: 'conv-b',
        title: 'Quick Chat B',
        flowId: 'quickchat-b',
        quickChatModelId: 'model-alpha',
        createdAt: 2,
        updatedAt: 4,
        lastUserMessageAt: 4,
        status: 'completed' as const,
      };
      const convADetail = {
        ...convASummary,
        messages: [{ id: 'msg-a1', role: 'user', content: 'Inspect A', timestamp: 1 }],
      };
      const convBDetail = {
        ...convBSummary,
        messages: [{ id: 'msg-b1', role: 'user', content: 'Inspect B', timestamp: 2 }],
      };

      mockListConversations.mockResolvedValue([convASummary, convBSummary]);
      mockGetConversation.mockImplementation(async (id: string) =>
        id === 'conv-a' ? convADetail : convBDetail,
      );

      render(<Chat />);
      await waitFor(() => expect(mockGetConversation).toHaveBeenCalledWith('conv-a', expect.anything()));

      // Arm and pause Conversation A in the debugger
      fireEvent.click(screen.getByRole('button', { name: 'Debugger' }));
      expect(screen.getByTestId('debugger-pending')).toHaveTextContent('armed');

      const pauseReplyA = {
        status: 'paused_debug',
        conversation_id: 'conv-a',
        debugState: {
          flowId: 'flow-research',
          title: 'Debug Chat A',
          updatedAt: 10,
          messages: convADetail.messages,
          trackingInfo: { nodeExecutionTracker: [] },
          status: 'paused_debug',
          currentNodeId: 'start',
          breakpoints: ['node-a'],
        },
      };
      mockStartCompletion.mockResolvedValueOnce(pauseReplyA);
      fireEvent.click(screen.getByRole('button', { name: 'Send message' }));

      await waitFor(() => expect(screen.getByTestId('debugger-canvas')).toHaveAttribute('data-conversation-id', 'conv-a'));
      expect(screen.getByTestId('chat-input')).toHaveAttribute('data-disabled', 'true');
      expect(screen.getByTestId('target-selector')).toHaveAttribute('data-disabled', 'true');

      // Switch to Conversation B while Conversation A is paused in the debugger
      fireEvent.click(screen.getByTestId('select-conv-b'));
      await waitFor(() => expect(mockGetConversation).toHaveBeenCalledWith('conv-b', expect.anything()));

      // Conversation B must NOT show Conversation A's debugger or lock Conversation B's controls
      expect(screen.queryByTestId('debugger-canvas')).not.toBeInTheDocument();
      expect(screen.queryByTestId('debugger-pending')).not.toBeInTheDocument();
      expect(screen.getByTestId('chat-input')).toHaveAttribute('data-disabled', 'false');
      expect(screen.getByTestId('target-selector')).toHaveAttribute('data-disabled', 'false');
      expect(screen.getByTestId('quickchat-controls')).toHaveAttribute('data-disabled', 'false');

      // Sending on Conversation B must NOT inherit Conversation A's flujodebug flag
      mockStartCompletion.mockResolvedValueOnce({
        status: 'completed',
        conversation_id: 'conv-b',
        messages: convBDetail.messages,
        updatedAt: 12,
      });
      fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
      await waitFor(() => expect(mockStartCompletion).toHaveBeenCalledTimes(2));
      expect(mockStartCompletion.mock.calls[1][0].metadata).not.toHaveProperty('flujodebug');

      // Switch back to Conversation A: its paused debugger session re-opens and targets conv-a
      mockGetConversation.mockImplementation(async (id: string) =>
        id === 'conv-a' ? { ...convADetail, status: 'paused_debug' } : convBDetail,
      );
      fireEvent.click(screen.getByTestId('select-conv-a'));
      await waitFor(() => expect(screen.getByTestId('debugger-canvas')).toHaveAttribute('data-conversation-id', 'conv-a'));
      expect(screen.getByTestId('chat-input')).toHaveAttribute('data-disabled', 'true');

      mockDebugStep.mockResolvedValueOnce(pauseReplyA);
      fireEvent.click(screen.getByRole('button', { name: 'Step next' }));
      await waitFor(() => expect(mockDebugStep).toHaveBeenCalledWith('conv-a'));
    });

    it('hydrates debugState from the server when opening an already paused_debug conversation', async () => {
      const parkedSummary = {
        id: 'conv-a',
        title: 'Parked Chat',
        flowId: 'flow-research',
        createdAt: 1,
        updatedAt: 5,
        status: 'paused_debug' as const,
      };
      mockListConversations.mockResolvedValue([parkedSummary]);
      mockGetConversation.mockResolvedValue({ ...parkedSummary, messages: [] });
      mockGetDebugState.mockResolvedValue({
        status: 'paused_debug',
        debugState: {
          flowId: 'flow-research',
          title: 'Parked Chat',
          updatedAt: 5,
          messages: [],
          trackingInfo: { nodeExecutionTracker: [] },
          status: 'paused_debug',
          currentNodeId: 'start',
        },
        breakpoints: ['start'],
      });

      render(<Chat />);

      await waitFor(() => expect(mockGetDebugState).toHaveBeenCalledWith('conv-a'));
      expect(await screen.findByTestId('debugger-canvas')).toHaveAttribute('data-conversation-id', 'conv-a');
    });

    it('closes paused debugger immediately without flashing pending panel or re-hydrating during detach', async () => {
      const parkedSummary = {
        id: 'conv-a',
        title: 'Parked Chat',
        flowId: 'flow-research',
        createdAt: 1,
        updatedAt: 5,
        status: 'paused_debug' as const,
      };
      mockListConversations.mockResolvedValue([parkedSummary]);
      mockGetConversation.mockResolvedValue({ ...parkedSummary, messages: [] });
      mockGetDebugState.mockResolvedValue({
        status: 'paused_debug',
        debugState: {
          flowId: 'flow-research',
          title: 'Parked Chat',
          updatedAt: 5,
          messages: [],
          trackingInfo: { nodeExecutionTracker: [] },
          status: 'paused_debug',
          currentNodeId: 'start',
        },
        breakpoints: [],
      });

      render(<Chat />);
      await screen.findByTestId('debugger-canvas');
      mockGetDebugState.mockClear();

      const pendingDetach = deferred<{ paused: boolean }>();
      mockDetachDebugger.mockReturnValueOnce(pendingDetach.promise);
      mockDebugContinue.mockResolvedValueOnce({
        status: 'completed',
        conversation_id: 'conv-a',
        messages: [],
        updatedAt: 6,
      });

      fireEvent.click(screen.getByRole('button', { name: 'Detach debugger' }));

      // While detachDebugger is still awaiting, neither DebuggerCanvas nor DebuggerPendingPanel may appear
      expect(screen.queryByTestId('debugger-canvas')).not.toBeInTheDocument();
      expect(screen.queryByTestId('debugger-pending')).not.toBeInTheDocument();
      expect(mockGetDebugState).not.toHaveBeenCalled();

      mockGetConversation.mockResolvedValue({ ...parkedSummary, status: 'completed', messages: [] });
      await act(async () => {
        pendingDetach.resolve({ paused: true });
      });
      await waitFor(() => expect(mockDebugContinue).toHaveBeenCalledWith('conv-a'));
      expect(screen.queryByTestId('debugger-canvas')).not.toBeInTheDocument();
      expect(screen.queryByTestId('debugger-pending')).not.toBeInTheDocument();
      expect(mockGetDebugState).not.toHaveBeenCalled();
    });

    it('reconciles stale paused_debug summary when getDebugState reports the run already completed', async () => {
      const staleParkedSummary = {
        id: 'conv-a',
        title: 'Already Finished Elsewhere',
        flowId: 'flow-research',
        createdAt: 1,
        updatedAt: 5,
        status: 'paused_debug' as const,
      };
      mockListConversations.mockResolvedValue([staleParkedSummary]);
      mockGetConversation.mockResolvedValue({ ...staleParkedSummary, messages: [] });
      mockGetDebugState.mockResolvedValue({
        status: 'completed',
        debugState: {
          flowId: 'flow-research',
          title: 'Already Finished Elsewhere',
          updatedAt: 6,
          messages: [],
          trackingInfo: { nodeExecutionTracker: [] },
          status: 'completed',
        },
        breakpoints: [],
      });

      render(<Chat />);
      await waitFor(() => expect(mockGetDebugState).toHaveBeenCalledWith('conv-a'));
      await waitFor(() => expect(screen.getByTestId('chat-input')).toHaveAttribute('data-disabled', 'false'));
      expect(screen.queryByTestId('debugger-canvas')).not.toBeInTheDocument();
      expect(screen.queryByTestId('debugger-pending')).not.toBeInTheDocument();
    });
  });

  describe('#9.2 closing EventSource on switch to idle chat and fencing cross-conversation events/errors', () => {
    it('closes the active EventSource when switching to an idle chat and drops stale events and errors', async () => {
      window.localStorage.setItem('flujo-workflow-panel-visible', '1');
      const convARunning = {
        id: 'conv-a',
        title: 'Running Chat A',
        flowId: 'flow-research',
        createdAt: 1,
        updatedAt: 5,
        status: 'completed' as const,
        messages: [{ id: 'm-a', role: 'user', content: 'Run A', timestamp: 1 }],
      };
      const convBIdle = {
        id: 'conv-b',
        title: 'Idle Chat B',
        flowId: 'flow-research',
        createdAt: 2,
        updatedAt: 4,
        status: 'completed' as const,
        messages: [{ id: 'm-b', role: 'user', content: 'Hello B', timestamp: 2 }],
      };

      mockListConversations.mockResolvedValue([convARunning, convBIdle]);
      mockGetConversation.mockImplementation(async (id: string) =>
        id === 'conv-a' ? convARunning : convBIdle,
      );

      const streamClosers: Array<{ id: string; close: jest.Mock; handlers: EventStreamHandlers }> = [];
      mockSubscribeToEvents.mockImplementation((id: string, handlers: EventStreamHandlers) => {
        const close = jest.fn();
        streamClosers.push({ id, close, handlers });
        queueMicrotask(() => handlers.onOpen?.());
        return { close };
      });

      const completionA = deferred<unknown>();
      mockStartCompletion.mockReturnValueOnce(completionA.promise);

      render(<Chat />);
      await screen.findByText('Run A');

      fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
      await waitFor(() => expect(streamClosers.length).toBe(1));
      expect(streamClosers[0].id).toBe('conv-a');

      // Switch from running conv-a to idle conv-b
      fireEvent.click(screen.getByTestId('select-conv-b'));
      await screen.findByText('Hello B');

      // Old EventSource for conv-a must be closed immediately
      expect(streamClosers[0].close).toHaveBeenCalledTimes(1);

      // Late events from conv-a must never bleed into conv-b
      act(() => {
        streamClosers[0].handlers.onEvent({
          type: 'error',
          conversationId: 'conv-a',
          message: 'Background failure on A',
          seq: 10,
          timestamp: Date.now(),
        });
        streamClosers[0].handlers.onEvent({
          type: 'node:enter',
          conversationId: 'conv-a',
          node: { nodeId: 'leaked-node-a', nodeName: 'Leaked Node' },
          seq: 11,
          timestamp: Date.now(),
        });
        streamClosers[0].handlers.onEvent({
          type: 'todo:update',
          conversationId: 'conv-a',
          todos: [{ id: 't1', content: 'Leaked Todo', status: 'in_progress' }],
          seq: 12,
          timestamp: Date.now(),
        } as never);
      });

      expect(screen.queryByText(/Background failure on A/)).not.toBeInTheDocument();
      expect(screen.queryByTestId('todo-dock')).not.toBeInTheDocument();
      expect(screen.getByTestId('executed-nodes')).not.toHaveTextContent('leaked-node-a');

      // Switching back to still-running conv-a re-attaches a fresh EventSource, and switching away closes it again
      fireEvent.click(screen.getByTestId('select-conv-a'));
      await waitFor(() => expect(streamClosers.length).toBe(2));
      expect(streamClosers[1].id).toBe('conv-a');

      fireEvent.click(screen.getByTestId('select-conv-b'));
      await screen.findByText('Hello B');
      expect(streamClosers[1].close).toHaveBeenCalledTimes(1);

      // Background completion error on conv-a must not paint an error banner onto conv-b
      await act(async () => {
        completionA.reject(new Error('Completion crash on A'));
      });

      expect(screen.queryByText(/Completion crash on A/)).not.toBeInTheDocument();
      expect(screen.getByTestId('chat-input')).toHaveAttribute('data-disabled', 'false');
    });

    it('preserves deleteConversation and bulkDeleteConversations failure alerts across selection rollback', async () => {
      const convA = {
        id: 'conv-a',
        title: 'Protected Chat A',
        flowId: 'flow-research',
        createdAt: 1,
        updatedAt: 5,
        status: 'completed' as const,
        messages: [{ id: 'm-a', role: 'user', content: 'Keep A', timestamp: 1 }],
      };
      const convB = {
        id: 'conv-b',
        title: 'Chat B',
        flowId: 'flow-research',
        createdAt: 2,
        updatedAt: 4,
        status: 'completed' as const,
        messages: [{ id: 'm-b', role: 'user', content: 'Keep B', timestamp: 2 }],
      };

      mockListConversations.mockResolvedValue([convA, convB]);
      mockGetConversation.mockImplementation(async (id: string) => (id === 'conv-a' ? convA : convB));
      mockDeleteConversation.mockRejectedValueOnce(new Error('Delete denied'));

      render(<Chat />);
      await screen.findByText('Keep A');

      fireEvent.click(screen.getByTestId('delete-conv-a'));
      expect(await screen.findByText(/Delete denied/)).toBeInTheDocument();
      expect(screen.getByText('Keep A')).toBeInTheDocument();

      mockDeleteConversations.mockRejectedValueOnce(new Error('Bulk delete denied'));
      fireEvent.click(screen.getByTestId('bulk-delete-all'));
      expect(await screen.findByText(translate('en', 'chat.page.bulkDeleteFailed'))).toBeInTheDocument();
    });
  });

  describe('#9.6 split local-only conversation rename/flow switch, rollback isolation, and editingMessage reset', () => {
    it('keeps rename and agent switches local on unsent split chats and clears editingMessage on switch', async () => {
      const convA = {
        id: 'conv-a',
        title: 'Original Thread',
        flowId: 'flow-research',
        createdAt: 1,
        updatedAt: 5,
        status: 'completed' as const,
        messages: [{ id: 'm-1', role: 'user', content: 'First prompt', timestamp: 1 }],
      };
      const convB = {
        id: 'conv-b',
        title: 'Second Thread',
        flowId: 'flow-research',
        createdAt: 2,
        updatedAt: 4,
        status: 'completed' as const,
        messages: [{ id: 'm-2', role: 'user', content: 'Second prompt', timestamp: 2 }],
      };

      mockListConversations.mockResolvedValue([convA, convB]);
      mockGetConversation.mockImplementation(async (id: string) => (id === 'conv-a' ? convA : convB));

      render(<Chat />);
      await waitFor(() => expect(screen.getByText('First prompt')).toBeInTheDocument());

      // Begin editing message m-1 on conv-a, then switch to conv-b -> editing state must clear
      fireEvent.click(screen.getByRole('button', { name: 'Edit m-1' }));
      expect(screen.getByTestId('chat-input')).toHaveAttribute('data-editing', 'm-1');

      fireEvent.click(screen.getByTestId('select-conv-b'));
      await waitFor(() => expect(screen.getByText('Second prompt')).toBeInTheDocument());
      expect(screen.getByTestId('chat-input')).toHaveAttribute('data-editing', '');

      // Split conv-b into an unsent local-only conversation
      fireEvent.click(screen.getByRole('button', { name: 'Split m-2' }));
      await waitFor(() => expect(screen.getAllByText(/Split from Second Thread/i).length).toBeGreaterThan(0));

      // Rename the local-only split conversation -> must NOT PATCH backend
      fireEvent.click(screen.getByLabelText(/Rename conversation/i));
      const titleInput = screen.getByDisplayValue(/Split from Second Thread/i);
      fireEvent.change(titleInput, { target: { value: 'Local Branch Title' } });
      fireEvent.keyDown(titleInput, { key: 'Enter' });

      await waitFor(() => expect(screen.getAllByText('Local Branch Title').length).toBeGreaterThan(0));
      expect(mockUpdateConversationTitle).not.toHaveBeenCalled();

      // Switch agent on the local-only split conversation (confirming modal) -> must NOT PATCH backend
      fireEvent.click(screen.getByRole('button', { name: 'Switch to Writing Agent' }));
      const confirmDialog = await screen.findByRole('dialog');
      fireEvent.click(within(confirmDialog).getByRole('button', { name: 'Switch agent' }));

      await waitFor(() => expect(screen.getByTestId('target-selector')).toHaveAttribute('data-flow', 'flow-writing'));
      expect(mockUpdateConversationFlow).not.toHaveBeenCalled();
    });

    it('does not clobber another conversation when an in-flight flow switch PATCH fails after navigation', async () => {
      const convA = {
        id: 'conv-a',
        title: 'Chat A',
        flowId: 'flow-research',
        createdAt: 1,
        updatedAt: 5,
        messages: [],
      };
      const convB = {
        id: 'conv-b',
        title: 'Chat B',
        flowId: 'flow-writing',
        createdAt: 2,
        updatedAt: 4,
        messages: [{ id: 'b-msg', role: 'user', content: 'Stay on B', timestamp: 2 }],
      };

      mockListConversations.mockResolvedValue([convA, convB]);
      mockGetConversation.mockImplementation(async (id: string) => (id === 'conv-a' ? convA : convB));

      const patchFlowA = deferred<unknown>();
      mockUpdateConversationFlow.mockReturnValueOnce(patchFlowA.promise);

      render(<Chat />);
      await waitFor(() => expect(mockGetConversation).toHaveBeenCalledWith('conv-a', expect.anything()));

      // Trigger flow switch on empty conv-a (no confirmation dialog when messages are empty)
      fireEvent.click(screen.getByRole('button', { name: 'Switch to Writing Agent' }));
      await waitFor(() => expect(mockUpdateConversationFlow).toHaveBeenCalledWith('conv-a', 'flow-writing'));

      // Navigate to conv-b before conv-a's PATCH rejects
      fireEvent.click(screen.getByTestId('select-conv-b'));
      await waitFor(() => expect(screen.getByText('Stay on B')).toBeInTheDocument());

      await act(async () => {
        patchFlowA.reject(new Error('PATCH failed on A'));
      });

      // Chat B's view and flow must remain intact with no error banner from A
      expect(screen.getByText('Stay on B')).toBeInTheDocument();
      expect(screen.getByTestId('target-selector')).toHaveAttribute('data-flow', 'flow-writing');
      expect(screen.queryByText(/PATCH failed on A/)).not.toBeInTheDocument();
    });

    it('seeds non-QuickChat split conversations with their custom title on first send and tracks server persistence', async () => {
      const convA = {
        id: 'conv-a',
        title: 'Main Research',
        flowId: 'flow-research',
        createdAt: 1,
        updatedAt: 5,
        status: 'completed' as const,
        messages: [{ id: 'm-1', role: 'user', content: 'Seed message', timestamp: 1 }],
      };

      mockListConversations.mockResolvedValue([convA]);
      mockGetConversation.mockImplementation(async (id: string) =>
        id === 'conv-a'
          ? convA
          : {
              id,
              title: 'Renamed Split Branch',
              flowId: 'flow-research',
              createdAt: 10,
              updatedAt: 12,
              status: 'completed' as const,
              messages: convA.messages,
            },
      );

      render(<Chat />);
      await screen.findByText('Seed message');

      // Split conv-a and rename the local-only split before its first send
      fireEvent.click(screen.getByRole('button', { name: 'Split m-1' }));
      await waitFor(() => expect(screen.getAllByText(/Split from Main Research/i).length).toBeGreaterThan(0));

      fireEvent.click(screen.getByLabelText(/Rename conversation/i));
      const titleInput = screen.getByDisplayValue(/Split from Main Research/i);
      fireEvent.change(titleInput, { target: { value: 'Renamed Split Branch' } });
      fireEvent.keyDown(titleInput, { key: 'Enter' });
      await waitFor(() => expect(screen.getAllByText('Renamed Split Branch').length).toBeGreaterThan(0));
      expect(mockCreateConversation).not.toHaveBeenCalled();

      // First send succeeds on createConversation, then fails on completions -> conversation is now on server,
      // so a subsequent rename PATCHes the server instead of treating it as local-only!
      mockCreateConversation.mockImplementationOnce(async (payload: { id: string; title: string; flowId: string | null }) => ({
        id: payload.id,
        title: payload.title,
        flowId: payload.flowId,
        createdAt: 10,
        updatedAt: 10,
      }));
      mockStartCompletion.mockRejectedValueOnce(new Error('First completion failed'));

      fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
      await waitFor(() =>
        expect(mockCreateConversation).toHaveBeenCalledWith(
          expect.objectContaining({
            title: 'Renamed Split Branch',
            flowId: 'flow-research',
          }),
        ),
      );
      await screen.findByText(/First completion failed/);

      const splitId = mockCreateConversation.mock.calls[0][0].id as string;
      mockUpdateConversationTitle.mockResolvedValueOnce({
        id: splitId,
        title: 'Server Patched Title',
        flowId: 'flow-research',
        createdAt: 10,
        updatedAt: 11,
      });

      fireEvent.click(screen.getByLabelText(/Rename conversation/i));
      const retryTitleInput = screen.getByDisplayValue('Renamed Split Branch');
      fireEvent.change(retryTitleInput, { target: { value: 'Server Patched Title' } });
      fireEvent.keyDown(retryTitleInput, { key: 'Enter' });

      await waitFor(() =>
        expect(mockUpdateConversationTitle).toHaveBeenCalledWith(splitId, 'Server Patched Title'),
      );
    });

    it('seeds Persona split conversations with flowId null and personaTargetId, and keeps localOnly if createConversation fails', async () => {
      const personaConv = {
        id: 'conv-a',
        title: 'Ada Main Chat',
        flowId: null,
        personaId: 'persona-ada',
        personaBehaviorSlotKey: 'research',
        createdAt: 1,
        updatedAt: 5,
        status: 'completed' as const,
        messages: [{ id: 'm-p1', role: 'user', content: 'Persona prompt', timestamp: 1 }],
      };

      mockListConversations.mockResolvedValue([personaConv]);
      mockGetConversation.mockResolvedValue(personaConv);

      render(<Chat />);
      await screen.findByText('Persona prompt');

      fireEvent.click(screen.getByRole('button', { name: 'Split m-p1' }));
      await waitFor(() => expect(screen.getAllByText(/Split from Ada Main Chat/i).length).toBeGreaterThan(0));

      // When createConversation itself fails, the split must remain local-only (so rename still stays local without 404 PATCH)
      mockCreateConversation.mockRejectedValueOnce(new Error('Create failed offline'));
      fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
      await waitFor(() =>
        expect(mockCreateConversation).toHaveBeenCalledWith(
          expect.objectContaining({
            flowId: null,
            personaTargetId: 'persona-ada',
            personaBehaviorSlotKey: 'research',
          }),
        ),
      );
      await screen.findByText(/Create failed offline/);

      fireEvent.click(screen.getByLabelText(/Rename conversation/i));
      const titleInput = screen.getByDisplayValue(/Split from Ada Main Chat/i);
      fireEvent.change(titleInput, { target: { value: 'Offline Persona Branch' } });
      fireEvent.keyDown(titleInput, { key: 'Enter' });

      await waitFor(() => expect(screen.getAllByText('Offline Persona Branch').length).toBeGreaterThan(0));
      expect(mockUpdateConversationTitle).not.toHaveBeenCalled();
    });
  });

  describe('#9.4 FlowBuilder concurrent handleSave chains newer edits during an in-flight save', () => {
    it('persists edits made while an earlier save is still in flight before Save & Continue navigates', async () => {
      window.localStorage.setItem(
        workspaceLocalStorageKey('flujo-ui:flow-builder:mode'),
        JSON.stringify('advanced'),
      );

      const firstSave = deferred<boolean>();
      const secondSave = deferred<boolean>();
      const onSave = jest
        .fn()
        .mockReturnValueOnce(firstSave.promise)
        .mockReturnValueOnce(secondSave.promise);
      const builderRef = React.createRef<{ requestNavigation: (navigate: () => void) => void }>();
      const onNavigate = jest.fn();

      render(
        <FlowBuilder
          ref={builderRef}
          initialFlow={baseFlows[0] as never}
          onSave={onSave}
          onDelete={() => undefined}
          allFlows={baseFlows as never}
        />,
      );

      fireEvent.change(screen.getByLabelText('Agent name'), { target: { value: 'Revision One' } });
      fireEvent.keyDown(document, { key: 's', ctrlKey: true });
      await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
      expect(onSave.mock.calls[0][0].name).toBe('Revision One');

      // Edit again while the first save is still in flight, then request navigation -> Save changes
      fireEvent.change(screen.getByLabelText('Agent name'), { target: { value: 'Revision Two' } });
      act(() => {
        builderRef.current?.requestNavigation(onNavigate);
      });
      const unsavedDialog = await screen.findByRole('dialog');
      fireEvent.click(within(unsavedDialog).getByRole('button', { name: /Save changes/i }));

      // Finishing the first save MUST chain a second save for Revision Two before navigating
      await act(async () => {
        firstSave.resolve(true);
      });
      await waitFor(() => expect(onSave).toHaveBeenCalledTimes(2));
      expect(onSave.mock.calls[1][0].name).toBe('Revision Two');
      expect(onNavigate).not.toHaveBeenCalled();

      await act(async () => {
        secondSave.resolve(true);
      });
      await waitFor(() => expect(onNavigate).toHaveBeenCalledTimes(1));
      expect(screen.getByLabelText('Save status: Saved')).toBeInTheDocument();
    });
    it('persists edits made during an in-flight Ctrl+S when Ctrl+S is pressed again', async () => {
      window.localStorage.setItem(
        workspaceLocalStorageKey('flujo-ui:flow-builder:mode'),
        JSON.stringify('advanced'),
      );

      const firstSave = deferred<boolean>();
      const secondSave = deferred<boolean>();
      const onSave = jest
        .fn()
        .mockReturnValueOnce(firstSave.promise)
        .mockReturnValueOnce(secondSave.promise);

      render(
        <FlowBuilder
          initialFlow={baseFlows[0] as never}
          onSave={onSave}
          onDelete={() => undefined}
          allFlows={baseFlows as never}
        />,
      );

      fireEvent.change(screen.getByLabelText('Agent name'), { target: { value: 'First Save Name' } });
      fireEvent.keyDown(document, { key: 's', ctrlKey: true });
      await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));

      // Edit during the in-flight save and press Ctrl+S again
      fireEvent.change(screen.getByLabelText('Agent name'), { target: { value: 'Second Save Name' } });
      fireEvent.keyDown(document, { key: 's', ctrlKey: true });

      await act(async () => {
        firstSave.resolve(true);
      });
      await waitFor(() => expect(onSave).toHaveBeenCalledTimes(2));
      expect(onSave.mock.calls[1][0].name).toBe('Second Save Name');

      await act(async () => {
        secondSave.resolve(true);
      });
      await waitFor(() => expect(screen.getByLabelText('Save status: Saved')).toBeInTheDocument());
    });
  });
  describe('#9.5 FlowsPage Persona "Back to setup" routes through FlowBuilder unsaved-changes guard', () => {
    it('prompts Save/Discard instead of discarding dirty Persona Behavior edits on Back to setup', async () => {
      window.localStorage.setItem(
        workspaceLocalStorageKey('flujo-ui:flow-builder:mode'),
        JSON.stringify('advanced'),
      );

      window.history.replaceState(
        {},
        '',
        '/flows?flow=flow-research&mode=edit&returnTo=%2Fpersonas%2Fada',
      );

      render(<FlowsPage />);
      const nameInput = await screen.findByLabelText('Agent name');

      fireEvent.change(nameInput, { target: { value: 'Updated Persona Flow' } });

      fireEvent.click(screen.getByRole('button', { name: /Back to Persona Setup/i }));

      // Navigation must be held behind the unsaved-changes modal
      expect(mockRouterPush).not.toHaveBeenCalledWith('/personas/ada');
      const dialog = await screen.findByRole('dialog');

      fireEvent.click(within(dialog).getByRole('button', { name: /Save changes/i }));
      await waitFor(() =>
        expect(mockUpdateFlow).toHaveBeenCalledWith(
          expect.objectContaining({ id: 'flow-research', name: 'Updated Persona Flow' }),
        ),
      );
      await waitFor(() => expect(mockRouterPush).toHaveBeenCalledWith('/personas/ada'));
    });
  });

  describe('#9.3 MeetingsManager out-of-order response guards and keyed MeetingView reset', () => {
    it('ignores stale foreground loadDetail responses after switching meetings via New meeting', async () => {
      const detailA = deferred<MeetingDetailResponse>();
      const detailCreated = deferred<MeetingDetailResponse>();
      const recordA = makeMeetingRecord('meeting-a', 'Stale Meeting A');
      const createdRecord = makeMeetingRecord('meeting-new', 'Fresh Meeting B', 'draft');
      const startedRecord = makeMeetingRecord('meeting-new', 'Fresh Meeting B', 'running');

      mockMeetingsList.mockResolvedValue([]);
      mockMeetingsGet.mockImplementation((id: string) =>
        id === 'meeting-a' ? detailA.promise : detailCreated.promise,
      );
      const startCreated = deferred<MeetingRecord>();
      mockMeetingsCreate.mockResolvedValue(createdRecord);
      mockMeetingsStart.mockReturnValue(startCreated.promise);

      window.history.replaceState({}, '', '/meetings?meeting=meeting-a');
      render(<MeetingsManager />);

      await waitFor(() => expect(mockMeetingsGet).toHaveBeenCalledWith('meeting-a', expect.anything()));

      // Switch active meeting by creating a new meeting while meeting-a's foreground GET is still pending
      fireEvent.click(screen.getByRole('button', { name: /New meeting/i }));
      fireEvent.click(await screen.findByRole('button', { name: 'Submit follow-up wizard' }));
      await waitFor(() => expect(screen.getByRole('heading', { level: 1, name: 'Fresh Meeting B' })).toBeInTheDocument());

      // Stale meeting-a GET resolves late -> must NOT overwrite Fresh Meeting B with Stale Meeting A
      await act(async () => {
        detailA.resolve({ meeting: recordA, events: [] });
      });
      expect(screen.getByRole('heading', { level: 1, name: 'Fresh Meeting B' })).toBeInTheDocument();
      expect(screen.queryByRole('heading', { name: 'Stale Meeting A' })).not.toBeInTheDocument();

      await act(async () => {
        startCreated.resolve(startedRecord);
        detailCreated.resolve({ meeting: startedRecord, events: [] });
      });
      expect(screen.getByRole('heading', { level: 1, name: 'Fresh Meeting B' })).toBeInTheDocument();
    });

    it('discards out-of-order resume/loadDetail responses when switching A -> list -> B and resets humanMotions on follow-up', async () => {
      const summaryA: MeetingSummary = {
        id: 'meeting-a',
        title: 'Architecture Review',
        status: 'completed',
        roundNumber: 1,
        participantCount: 1,
        participantNames: ['Analyst'],
        createdAt: 10,
        updatedAt: 20,
      } as unknown as MeetingSummary;
      const summaryB: MeetingSummary = {
        id: 'meeting-b',
        title: 'Release Signoff',
        status: 'completed',
        roundNumber: 1,
        participantCount: 1,
        participantNames: ['Analyst'],
        createdAt: 15,
        updatedAt: 30,
      } as unknown as MeetingSummary;

      const detailA = deferred<MeetingDetailResponse>();
      const detailB = deferred<MeetingDetailResponse>();
      const recordA = makeMeetingRecord('meeting-a', 'Architecture Review');
      const recordB = makeMeetingRecord('meeting-b', 'Release Signoff');
      const followupRecord = makeMeetingRecord('meeting-c', 'Follow-up: Release Signoff', 'running');

      mockMeetingsList.mockResolvedValue([summaryA, summaryB]);
      mockMeetingsGet.mockImplementation((id: string) => {
        if (id === 'meeting-a') return detailA.promise;
        if (id === 'meeting-b') return detailB.promise;
        return Promise.resolve({ meeting: followupRecord, events: [] });
      });
      mockMeetingsCreate.mockResolvedValue(followupRecord);
      mockMeetingsStart.mockResolvedValue(followupRecord);

      window.history.replaceState({}, '', '/meetings');
      render(<MeetingsManager />);

      // Open Meeting A first, let it load, propose a human motion, then trigger a slow refresh/resume on A before switching to B
      fireEvent.click(await screen.findByText('Architecture Review'));
      const resumeA = deferred<MeetingRecord>();
      mockMeetingsResume.mockReturnValueOnce(resumeA.promise);

      await act(async () => {
        detailA.resolve({ meeting: recordA, events: [] });
      });
      expect(await screen.findByRole('button', { name: 'Propose human motion' })).toBeInTheDocument();

      // Add a local human motion in Meeting A
      fireEvent.click(screen.getByRole('button', { name: 'Propose human motion' }));
      expect(screen.getByTestId('meeting-motions')).toHaveTextContent('Human motion for Architecture Review');

      // Start a slow Continue on Meeting A, then click Back and open Meeting B while Meeting A's request is still in flight
      fireEvent.click(screen.getByRole('button', { name: /Continue/i }));
      fireEvent.click(screen.getByRole('button', { name: /All meetings|Back/i }));
      fireEvent.click(await screen.findByText('Release Signoff'));

      // Meeting A's slow resume resolves WHILE Meeting B's loadDetail is still pending -> must NOT overwrite B or flash Not Found
      await act(async () => {
        resumeA.resolve({ ...recordA, status: 'running' });
      });
      expect(screen.queryByText(/not found/i)).not.toBeInTheDocument();
      expect(screen.queryByText('Human motion for Architecture Review')).not.toBeInTheDocument();

      // Now resolve Meeting B
      await act(async () => {
        detailB.resolve({ meeting: recordB, events: [] });
      });
      expect(await screen.findByRole('heading', { level: 1, name: 'Release Signoff' })).toBeInTheDocument();
      expect(screen.getByTestId('meeting-motions')).toHaveTextContent('');

      // Propose a human motion in Meeting B, then create a Follow-up Meeting C -> MeetingView remounts cleanly with empty motions
      fireEvent.click(screen.getByRole('button', { name: 'Propose human motion' }));
      expect(screen.getByTestId('meeting-motions')).toHaveTextContent('Human motion for Release Signoff');

      fireEvent.click(screen.getByRole('button', { name: /Follow-up/i }));
      fireEvent.click(await screen.findByRole('button', { name: 'Submit follow-up wizard' }));

      await waitFor(() =>
        expect(screen.getByRole('heading', { level: 1, name: 'Follow-up: Release Signoff' })).toBeInTheDocument(),
      );
      expect(screen.getByTestId('meeting-motions')).toHaveTextContent('');
    });
  });

  describe('#9.7 AskFlujoDock fences and aborts in-flight turns across reset and model switches', () => {
    it('aborts an in-flight completion on reset, unlocks composer immediately, and discards late turn output', async () => {
      mockAskFlujoContext.open = true;
      mockSynthesizeQuickChat.mockResolvedValue({
        flow: { id: 'quickchat-ask', name: 'Ask FLUJO', nodes: [], edges: [] },
      });
      mockCreateConversation.mockResolvedValue({});
      mockGetConversation.mockResolvedValue({
        id: 'ask-conv-1',
        messages: [
          {
            id: 'late-assistant',
            role: 'assistant',
            content: 'Stale answer from deleted session',
          },
        ],
      });

      const originalFetch = global.fetch;
      const inFlightCompletion = deferred<Response>();
      let capturedSignal: AbortSignal | undefined;
      global.fetch = jest.fn((_input: RequestInfo | URL, init?: RequestInit) => {
        capturedSignal = init?.signal ?? undefined;
        return inFlightCompletion.promise;
      }) as typeof fetch;

      try {
        render(<AskFlujoDock />);
        const input = await screen.findByPlaceholderText(/Ask about this page/i);
        await waitFor(() => expect(input).not.toBeDisabled());

        fireEvent.change(input, { target: { value: 'Explain this agent' } });
        fireEvent.keyDown(input, { key: 'Enter' });

        await waitFor(() => expect(global.fetch).toHaveBeenCalledTimes(1));
        expect(input).toBeDisabled();

        // Reset the conversation while the completion request is still in flight
        fireEvent.click(screen.getByRole('button', { name: /New Ask FLUJO conversation/i }));

        expect(capturedSignal?.aborted).toBe(true);
        await waitFor(() => expect(input).not.toBeDisabled());
        expect(mockDeleteConversation).toHaveBeenCalledTimes(1);

        // Even if the stale response resolves late, its message/actions must never pollute the reset dock
        await act(async () => {
          inFlightCompletion.resolve({
            ok: true,
            status: 200,
            json: async () => ({
              choices: [{ message: { content: 'Stale answer from deleted session' } }],
            }),
          } as Response);
        });

        expect(screen.queryByText('Stale answer from deleted session')).not.toBeInTheDocument();
        expect(mockAskFlujoContext.applyPageAction).not.toHaveBeenCalled();
      } finally {
        global.fetch = originalFetch;
      }
    });

    it('cleans up an orphaned mid-creation conversation when switching models during ensureConversation', async () => {
      mockAskFlujoContext.open = true;
      mockSynthesizeQuickChat.mockResolvedValue({
        flow: { id: 'quickchat-ask', name: 'Ask FLUJO', nodes: [], edges: [] },
      });
      const pendingCreate = deferred<unknown>();
      let createdId = '';
      mockCreateConversation.mockImplementationOnce((payload: { id: string }) => {
        createdId = payload.id;
        return pendingCreate.promise;
      });

      render(<AskFlujoDock />);
      const input = await screen.findByPlaceholderText(/Ask about this page/i);
      await waitFor(() => expect(input).not.toBeDisabled());

      fireEvent.change(input, { target: { value: 'First model turn' } });
      fireEvent.keyDown(input, { key: 'Enter' });
      await waitFor(() => expect(mockCreateConversation).toHaveBeenCalledTimes(1));

      // Switch model while createConversation is still in flight
      fireEvent.mouseDown(screen.getByLabelText(/Model/i));
      fireEvent.click(await screen.findByRole('option', { name: 'Beta AI' }));

      await waitFor(() => expect(input).not.toBeDisabled());

      // Resolve the orphaned createConversation from the previous model session -> must be deleted, not adopted
      await act(async () => {
        pendingCreate.resolve({});
      });
      await waitFor(() => expect(mockDeleteConversation).toHaveBeenCalledWith(createdId));
    });
  });
});
