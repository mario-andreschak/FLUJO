"use client";
import { cancelPendingElicitation, clearPendingQuestion, shouldHydratePendingInputs } from './elicitationState';
import { isRepeatClick } from '@/frontend/utils/repeatClick';

import React, { useState, useEffect, useLayoutEffect, useRef, useCallback, useMemo, useSyncExternalStore } from 'react';
import { useRouter } from 'next/navigation';
import { Box, Paper, Typography, Divider, CircularProgress, Alert, Button, Chip, Dialog, DialogTitle, DialogContent, DialogContentText, DialogActions, Drawer, IconButton, Tooltip, TextField, ToggleButton, ToggleButtonGroup, useMediaQuery } from '@mui/material';
import { useTheme } from '@mui/material/styles';
import ScrollNavCluster from '@/frontend/components/shared/ScrollNavCluster';
import { useChatScrollNav } from '@/frontend/components/Chat/hooks/useChatScrollNav';
import BoltIcon from '@mui/icons-material/Bolt';
import CheckCircleIcon from '@mui/icons-material/CheckCircle';
import ErrorOutlineIcon from '@mui/icons-material/ErrorOutlined';
import ChevronLeftIcon from '@mui/icons-material/ChevronLeft';
import ChevronRightIcon from '@mui/icons-material/ChevronRight';
import ViewSidebarIcon from '@mui/icons-material/ViewSidebar';
import AccountTreeIcon from '@mui/icons-material/AccountTree';
import AccountTreeOutlinedIcon from '@mui/icons-material/AccountTreeOutlined';
import ScheduleIcon from '@mui/icons-material/Schedule';
import AddCommentOutlinedIcon from '@mui/icons-material/AddCommentOutlined';
import ChatBubbleOutlineRoundedIcon from '@mui/icons-material/ChatBubbleOutlineRounded';
import DataObjectRoundedIcon from '@mui/icons-material/DataObjectRounded';
import SearchIcon from '@mui/icons-material/Search';
import { useLocalStorage, StorageKey } from '@/utils/storage';
import ChatHistory from './ChatHistory';
import { LocalOnlyConversationIds } from './localOnlyConversations';
import { startSidebarRefresh } from './sidebarRefresh';
import { withDeadline } from './deadline';
import { useBatchedCallback, useDebouncedValue, useInterval, useTimeout } from '@/frontend/hooks/timing';
import { useKeyChange, useKeyedState } from './hooks/useKeyedState';
import { readWorkspaceUiPreference } from '@/frontend/hooks/useUiPreference';
import { CONVERSATION_PINS_PREFERENCE } from '@/utils/shared/conversationPins';
import { isStoppedConversation } from '@/utils/shared/conversationStatus';
import ChatMessages from './ChatMessages';
import type { CanvasLaunchInfo, PendingElicitation, PendingQuestion } from './ChatMessages';
import ChatTranscriptSearch from './ChatTranscriptSearch';
import { buildSearchableBubbles, findConversationSearchMatches } from './conversationSearch';
import type { HumanTaskAnswerResult } from './HumanTaskCard';
import type { HumanAnswer } from '@/utils/shared/humanStep';
import type { CapturedToolResource } from './toolCallPairing';
import { buildSplitMessages, type SplitHalf } from './conversationSplit';
import ChatInput from './ChatInput';
import ChatProjectChip from '@/frontend/components/Projects/ChatProjectChip';
import { buildApiContent, type Attachment, type ChatMessage } from './chatApiContent';
export { buildApiContent, type Attachment, type ChatMessage } from './chatApiContent';
import ApprovedMcpSkillsContext from './ApprovedMcpSkillsContext';
import DevCanvasDock, { type CanvasDockLayout } from './DevCanvasDock'; // #216: docked MCP Apps canvas
import {
  DEFAULT_CANVAS_TAB_CAP,
  emptyCanvasState,
  enforceCap,
  openCanvasApp,
  updateCanvasApp,
  setActiveCanvasTab,
  closeCanvasApp,
  canvasEntries,
  canvasKey,
  shouldOpenCanvasApp,
  type CanvasState,
  type CanvasAppInput,
} from './canvasState';
import {
  jsonUtf8ByteLength,
  MAX_MCP_APP_CONTEXT_BYTES,
} from './McpAppFrame';
import {
  QueueMap,
  QueuedMessage,
  enqueue as enqueueMsg,
  dequeue as dequeueMsg,
  clearQueue as clearMsgQueue,
  removeQueued as removeQueuedMsg,
  requeueFront as requeueFrontMsg,
  getQueue as getMsgQueue,
  peekQueue as peekMsgQueue,
  canDrain as canDrainQueue,
  drainHoldReason,
} from './chatQueue';
import LiveRunIndicator, { LiveRunStats, toolProgressStatus } from './LiveRunIndicator';
import { liveToolOutput } from './liveToolOutput';
import TodoDock from './TodoDock';
import ConversationStats from './ConversationStats';
import { useChatSlashCommands } from './useChatSlashCommands';
import ChatGoalBar from './ChatGoalBar';
import WorkflowDock from './WorkflowDock';
import { useChatWorkflows } from './useChatWorkflows';
import UltrateamCard from './UltrateamCard';
import type { ChatSlashContext } from './chatSlashCommands';
import ChatTargetSelector from './ChatTargetSelector';
import { personaChatRoutingMetadata } from './personaChatTarget';
import QuickChatDialog, { QuickChatStartSelection } from './QuickChatDialog';
import QuickChatModelControls from './QuickChatModelControls';
import { useQuickChatConfig, type QuickChatConfig } from './hooks/useQuickChatConfig';
import type { ConversationModelOverrides } from '@/shared/types/model/overrides';
import DebuggerCanvas from './DebuggerCanvas';
import DebuggerConversation from './DebuggerConversation';
import DebuggerPendingPanel from './DebuggerPendingPanel';
import { RunRequests, type RunRequest } from './runRequests';
import ExecutedFlowPanel from './ExecutedFlowPanel';
import ModelTurnTimeline from './ModelTurnTimeline';
import ModelTurnInspector, { ArchivedModelTurnChat, type ModelTurnInspectorTab } from './ModelTurnInspector';
import { isQuickChatFlowId } from '@/utils/shared/quickChat';
import type { RecoveryRecord, PendingInputSnapshot } from '@/shared/types/execution/events';
import type { NormalizedChatError } from '@/shared/types/execution/errors';
import ChatErrorDetails from './ChatErrorDetails';
import { getStartNode } from '@/utils/shared/getStartNode';
import { v4 as uuidv4 } from 'uuid';
import OpenAI, { OpenAIError, APIError } from 'openai'; // Import APIError
import { flowService } from '@/frontend/services/flow';
import {
  chatService,
  ChatApiError,
  type SubflowRecoveryOptions,
  type SubflowRecoveryScope,
} from '@/frontend/services/chat';
import { createLogger } from '@/utils/logger';
import { withWorkspaceUrl } from '@/frontend/utils/workspaceSelection';
import {
  BIG_TUTORIAL_EVENT,
  emitBigTutorialEvent,
  isBigTutorialEvent,
} from '@/frontend/components/Tour/bigTutorialEvents';
import {
  ChatCompletionMetadata,
  FlujoChatMessage,
  type McpAppModelContext,
  type McpAppModelContextMap,
} from '@/shared/types/chat'; // Import the shared types
import type { DebuggerStateView } from '@/shared/types/execution/debuggerState';
import type { ModelInputSnapshot, WirePreviewResponse } from '@/shared/types/execution/modelInput';
import type { ExecutionEvent, ModelDeltaEvent, TodoEventItem } from '@/shared/types/execution/events'; // Live execution events (SSE)
import {
  mcpSkillCacheKey,
  type McpLoadedSkill,
  type McpSkillSelection,
} from '@/shared/types/mcp';
import type { ModelTurnIndexEntry } from '@/shared/types/modelTurn';
import ModelStatusLine, { modelStatusLine, type ModelStatusLineState } from './ModelStatusLine';
import { ModelTurnDetailCache } from './modelTurnDetailCache';
import { isModelTurnInspection, type ModelTurnView } from '@/frontend/services/chat/modelTurnInspection';
import {
  LiveActivity,
  EMPTY_LIVE_ACTIVITY,
  pruneLiveActivity,
  resourceActivityKey,
} from '@/utils/shared/liveActivity';
import { LiveLanes, EMPTY_LIVE_LANES, applyLaneEvent } from '@/utils/shared/liveLanes';
import { deriveExecutedNodeIds } from '@/utils/shared/executedNodes';
import { Flow, FlowNode } from '@/shared/types/flow'; // Import Flow and FlowNode types
import { createSameOriginChatClient } from '@/frontend/services/chat/openaiClient';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useStorage } from '@/frontend/contexts/StorageContext';
import { useAskFlujoPage } from '@/frontend/contexts/AskFlujoContext';
import type { AskFlujoUiAction } from '@/frontend/types/askFlujo';
import { highlightAskFlujoElement } from '@/frontend/utils/askFlujoActions';
import { useEntityDeepLink } from '@/frontend/hooks/useEntityDeepLink';
import { magicLinkPath } from '@/frontend/utils/magicLink';
import {
  NEW_CHAT_PARAM,
  consumeQuickActionToken,
  isQuickActionTokenPending,
  subscribeNewChatRequests,
} from '@/frontend/utils/quickActions';
import {
  latestMcpAppResultIdsByResource,
  observeNewMcpAppResultIds,
} from './mcpAppProjection';
import { applyModelDeltaBatch } from './modelDeltaBatch';
import { rememberAnsweredToolCall, unansweredToolCalls } from './answeredToolCalls';
import {
  getConversationMcpSkills,
  setActiveMcpSkillConversation,
  subscribeMcpSkillSession,
} from '@/frontend/services/mcp/skillSessionStore';
import {
  readDismissedMcpAppKeys,
  writeMcpAppDismissed,
  writeMcpAppsDismissed,
  readAutoOpenSuppressed,
  writeAutoOpenSuppressed,
} from './mcpAppPreferences';
import { ActionIcon } from '@/frontend/components/shared/actionIcons';

const log = createLogger('frontend/components/Chat/index');

/**
 * Stable function identity with fresh behavior. This is useful at memoized
 * component boundaries: streamed chat state can re-render the parent without
 * invalidating event-handler props on the otherwise unchanged sidebar.
 */
function useStableCallback<Args extends unknown[], Result>(
  callback: (...args: Args) => Result,
): (...args: Args) => Result {
  const callbackRef = useRef(callback);
  useLayoutEffect(() => { callbackRef.current = callback; });
  return useCallback((...args: Args) => callbackRef.current(...args), []);
}

// Represents the full conversation details including messages
export interface Conversation {
  id: string;
  title: string;
  messages: ChatMessage[];
  /** Bounded initial hydration metadata. Full durable history is opt-in. */
  transcriptWindow?: {
    truncated: boolean;
    loadedCount: number;
    totalCount: number;
    source: 'snapshot' | 'durable-log';
  };
  flowId: string | null;
  /** Currently bound model id for Quick Chat conversations. */
  quickChatModelId?: string;
  /** Per-conversation generation overrides (Quick Chat composer controls). */
  modelOverrides?: ConversationModelOverrides;
  /** Trusted-local Persona target/attribution. Drafts expose only personaId. */
  personaId?: string;
  /** User-selected Main role (`primary`) or named Persona Behavior. */
  personaBehaviorSlotKey?: string;
  activityId?: string;
  behaviorRevisionId?: string;
  /** Read-only retained evidence after Persona identity anonymization. */
  personaArchived?: true;
  requireApproval?: boolean;
  createdAt: number;
  updatedAt: number;
  status?: 'running' | 'awaiting_tool_approval' | 'paused_debug' | 'completed' | 'error' | 'capped';
  /** Additive durable cancellation/interruption/failure metadata (issue #355). */
  recovery?: RecoveryRecord;
  pendingInputs?: PendingInputSnapshot;
  parentConversationId?: string | null;
  rootConversationId?: string | null;
  /** Node where execution currently sits (server truth). May reference a node
   *  of a previously selected flow after a flow switch — validate before use. */
  currentNodeId?: string;
  /** Aggregated token totals for the conversation (accumulated by the backend). */
  usage?: {
    promptTokens: number;
    completionTokens: number;
    totalTokens: number;
    costUsd?: number;
    /** Cache RE-READ tokens (subset of promptTokens) — shown as "cached", not fresh (#87). */
    cacheReadTokens?: number;
    /** Cache-write tokens (subset of promptTokens) — fresh, but called out separately. */
    cacheWriteTokens?: number;
    /** Model calls whose AI server sent no token counts; shown as "not reported", not 0. */
    unreportedCalls?: number;
    byNode?: Record<string, {
      promptTokens: number;
      completionTokens: number;
      totalTokens: number;
      costUsd?: number;
      cacheReadTokens?: number;
      cacheWriteTokens?: number;
      unreportedCalls?: number;
    }>;
  };
  /** Latest individual model request and effective runtime window, when known. */
  contextInfo?: import('@/shared/types/model/contextUsage').ConversationContextInfo;
  /** Latest persisted future-turn context from each MCP App View. */
  mcpAppContexts?: McpAppModelContextMap;
  /** Issue #383: normalized terminal error, present when status === 'error'.
   *  Served by GET /v1/chat/conversations/[id] so the message + code survive
   *  a reload. */
  lastError?: NormalizedChatError;
  /** The calls a person still has to decide on, while status === 'awaiting_tool_approval'. */
  pendingToolCalls?: OpenAI.ChatCompletionMessageFunctionToolCall[];
}

export interface ChatApiResponse extends Partial<Conversation> {
  conversation_id?: string;
  pendingToolCalls?: OpenAI.ChatCompletionMessageFunctionToolCall[];
  debugState?: DebuggerStateView;
  error?: { message?: string };
  lastResponse?: DebuggerStateView['lastResponse'];
}

// Represents the summary item shown in the list
// Note: Backend GET /v1/chat/conversations returns this structure
export interface ConversationListItem {
  id: string;
  title: string;
  flowId: string | null;
  /** Currently bound model id for Quick Chat conversations (returned by PATCH). */
  quickChatModelId?: string;
  /** Per-conversation generation overrides (returned by PATCH). */
  modelOverrides?: ConversationModelOverrides;
  /** Trusted-local Persona target/attribution. Drafts expose only personaId. */
  personaId?: string;
  /** User-selected Main role (`primary`) or named Persona Behavior. */
  personaBehaviorSlotKey?: string;
  activityId?: string;
  behaviorRevisionId?: string;
  /** Read-only retained evidence after Persona identity anonymization. */
  personaArchived?: true;
  createdAt: number;
  updatedAt: number;
  /** Timestamp of the most recent user-role message; used for sidebar sort.
   *  Optional/null for legacy conversations (falls back to updatedAt). */
  lastUserMessageAt?: number | null;
  status?: 'running' | 'awaiting_tool_approval' | 'paused_debug' | 'completed' | 'error' | 'capped'; // 'capped' = graceful landing at turn cap (#253)
  recovery?: RecoveryRecord;
  /** Durable invocation origin recorded by runFlow. New UI-created
   *  conversations are seeded as `chat`; optional for legacy records. */
  source?: DebuggerStateView['source'] | null;
  /** Id of the scheduler planned-execution that originated this conversation
   *  (issue #181). Persisted on SharedState (#113); exposed read-only so the
   *  sidebar can group conversations by their Wave. null/undefined for ad-hoc
   *  chat/API conversations. */
  plannedExecutionId?: string | null;
  /** Conversation that spawned this one (subflow child conversations) -- issue
   *  #182. Absent/null => this conversation is a chain root. Used by the
   *  sidebar's "by chain" grouping to nest children under their parent. */
  parentConversationId?: string | null;
  /** Top-level conversation of this chain (computed at creation) -- issue #182.
   *  Lets the sidebar bucket a whole chain by its root in O(1). */
  rootConversationId?: string | null;
  /** Resolved display key for a persisted keyed child session. */
  sessionKey?: string;
  /** Internal stable correlation identity; never rendered in the chat UI. */
  sessionIdentity?: string;
  /** Issue #383: COMPACT error projection (message/code/class only, no
   *  redacted provider details/stack) so the sidebar's bulk listing stays
   *  small. Present when status === 'error'. */
  lastError?: { message: string; code?: string; errorClass?: NormalizedChatError['errorClass'] };
}

/**
 * One-shot request to REVEAL a conversation in the sidebar (issue #397).
 *
 * Deliberately separate from `currentConversationId`: ordinary clicks and
 * streamed list updates must never scroll the sidebar, only a URL-originated
 * deep link may. `requestKey` is monotonic so navigating away and back to the
 * SAME conversation still issues a fresh reveal, while unrelated rerenders
 * (same object identity) cannot.
 */
export interface ChatRevealRequest {
  id: string;
  requestKey: number;
}

/** Field-wise list equality, so the periodic silent refresh can keep the
 *  previous array identity (= no sidebar re-render) when nothing changed. */
const sameConversationLists = (a: ConversationListItem[], b: ConversationListItem[]): boolean =>
  a.length === b.length &&
  a.every((x, i) => {
    const y = b[i];
    return (
      x.id === y.id &&
      x.title === y.title &&
      x.flowId === y.flowId &&
      x.personaId === y.personaId &&
      x.activityId === y.activityId &&
      x.behaviorRevisionId === y.behaviorRevisionId &&
      x.personaArchived === y.personaArchived &&
      x.status === y.status &&
      x.recovery?.classification === y.recovery?.classification &&
      x.recovery?.updatedAt === y.recovery?.updatedAt &&
      x.plannedExecutionId === y.plannedExecutionId &&
      x.source === y.source &&
      x.parentConversationId === y.parentConversationId &&
      x.rootConversationId === y.rootConversationId &&
      x.sessionKey === y.sessionKey &&
      x.sessionIdentity === y.sessionIdentity &&
      x.createdAt === y.createdAt &&
      x.updatedAt === y.updatedAt &&
      x.lastUserMessageAt === y.lastUserMessageAt
    );
  });


/** The backend reports a user Stop as a model error coded 'cancelled' with the
 *  message "Execution cancelled by user." (mapped to a 500 by the OpenAI-shaped
 *  route). Recognise it from any error shape the SDK/REST layers throw so a
 *  deliberate Stop is never surfaced as a provider failure. */
const NO_KEYS: ReadonlySet<string> = new Set();
const SIDEBAR_PAGE_SIZE = 50;
const MODEL_DELTA_COMMIT_INTERVAL_MS = 125;
const TOOL_PROGRESS_COMMIT_INTERVAL_MS = 100;
const CHAT_HYDRATION_MESSAGE_LIMIT = 200;
// Once the server reports the shown run finished, how long the page waits for
// that run's own "done" event before it reloads the chat to check.
const MISSED_RUN_END_QUIET_MS = 10_000;
const isFinishedRunStatus = (status: Conversation['status']): boolean =>
  status === 'completed' || status === 'error' || status === 'capped';

const CANCELLED_MESSAGE_RE = /cancelled by user|execution cancelled/i;
const isCancellationError = (err: unknown): boolean => {
  const anyErr = err as { code?: unknown; error?: { code?: unknown }; message?: unknown; body?: { error?: unknown } };
  if (anyErr?.code === 'cancelled' || anyErr?.error?.code === 'cancelled') return true;
  const texts = [anyErr?.message, typeof anyErr?.body?.error === 'string' ? anyErr.body.error : undefined];
  return texts.some(t => typeof t === 'string' && CANCELLED_MESSAGE_RE.test(t));
};

function chatApiErrorMessage(error: ChatApiError): string {
  const body = error.body && typeof error.body === 'object'
    ? error.body as Record<string, unknown>
    : undefined;
  return typeof body?.error === 'string' ? body.error : error.message;
}

const Chat: React.FC = () => {
  const chatAreaRef = useRef<HTMLDivElement>(null);
  const router = useRouter();
  const theme = useTheme();
  const { t, tp } = useI18n();
  const { settings } = useStorage();
  const autoOpenMcpApps = settings?.experimental?.requireMcpAppLaunchClick !== true;
  const isCompactLayout = useMediaQuery(theme.breakpoints.down('lg'), { noSsr: true });
  const isPhoneLayout = useMediaQuery(theme.breakpoints.down('sm'), { noSsr: true });
  // --- State Management ---
  // List of conversation summaries for the sidebar, fetched from backend
  const [conversationList, setConversationList] = useState<ConversationListItem[]>([]);
  const [isLoadingHistory, setIsLoadingHistory] = useState<boolean>(true);
  const [isLoadingMoreHistory, setIsLoadingMoreHistory] = useState<boolean>(false);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [conversationPagination, setConversationPagination] = useState<{
    total: number;
    hasMore: boolean;
    nextCursor?: string;
  }>({ total: 0, hasMore: false });
  const conversationPaginationRef = useRef(conversationPagination);
  const loadedServerConversationCountRef = useRef(0);
  const updateConversationPagination = useCallback((next: typeof conversationPagination) => {
    conversationPaginationRef.current = next;
    setConversationPagination(next);
  }, []);

  // Full details of the currently selected conversation, fetched when selected
  const [detailedConversation, setDetailedConversation] = useState<Conversation | null>(null);
  const [isLoadingDetails, setIsLoadingDetails] = useState<boolean>(false);
  const [isLoadingFullTranscript, setIsLoadingFullTranscript] = useState<boolean>(false);
  const [detailsError, setDetailsError] = useState<string | null>(null);

  // Currently selected conversation ID (persisted)
  const [currentConversationId, setCurrentConversationIdStored] = useLocalStorage<string | null>(
    StorageKey.CURRENT_CONVERSATION_ID,
    null
  );
  const currentConversationIdRef = useRef<string | null>(currentConversationId);
  const [loadedMcpSkills, setLoadedMcpSkills] = useState<McpLoadedSkill[]>([]);
  const [selectedMcpSkillKeys, setSelectedMcpSkillKeys] = useKeyedState<ReadonlySet<string>>(
    currentConversationId,
    NO_KEYS,
  );
  const selectedMcpSkillSelections = useMemo<McpSkillSelection[]>(() => (
    loadedMcpSkills
      .filter((skill) => selectedMcpSkillKeys.has(mcpSkillCacheKey(
        skill.identity.serverName,
        skill.identity.skillUri,
        skill.manifest.digest,
      )))
      .map((skill) => ({
        serverName: skill.identity.serverName,
        skillUri: skill.identity.skillUri,
        manifestDigest: skill.manifest.digest,
      }))
  ), [loadedMcpSkills, selectedMcpSkillKeys]);
  useEffect(() => {
    setActiveMcpSkillConversation(currentConversationId);
    const sync = () => setLoadedMcpSkills(
      currentConversationId ? getConversationMcpSkills(currentConversationId) : [],
    );
    sync();
    return subscribeMcpSkillSession(sync);
  }, [currentConversationId]);
  const personaCreationPendingRef = useRef(false);
  const [capturedResourcesByToolCall, setCapturedResourcesByToolCall] = useKeyedState<
    Record<string, CapturedToolResource>
  >(currentConversationId, {});
  const observedMcpAppResultIdsRef = useRef<Map<string, Set<string>>>(new Map());
  // Ids only count while the shown details belong to the selected conversation.
  const [autoOpenMcpAppResultIds, setAutoOpenMcpAppResultIds] = useKeyedState<ReadonlySet<string>>(
    detailedConversation?.id === currentConversationId ? currentConversationId : null,
    NO_KEYS,
  );
  const [mcpAppDismissalVersion, setMcpAppDismissalVersion] = useState(0);
  const dismissedMcpAppKeys = useMemo<ReadonlySet<string>>(() => (
    currentConversationId
      ? new Set(readDismissedMcpAppKeys(currentConversationId))
      : new Set<string>()
  ), [currentConversationId, mcpAppDismissalVersion]);
  const setMcpAppDismissed = useCallback((
    conversationId: string,
    appKey: string,
    dismissed: boolean,
  ) => {
    writeMcpAppDismissed(conversationId, appKey, dismissed);
    setMcpAppDismissalVersion((version) => version + 1);
  }, []);
  const handleMcpAppManualOpen = useCallback((appKey: string) => {
    const owner = currentConversationIdRef.current;
    if (owner) setMcpAppDismissed(owner, appKey, false);
  }, [setMcpAppDismissed]);
  // #375: sticky "the user collapsed the whole canvas" intent. Read into React
  // state (not ad-hoc localStorage reads) so it re-renders `shouldAutoOpen`.
  const [mcpAppAutoOpenSuppressionVersion, setMcpAppAutoOpenSuppressionVersion] = useState(0);
  const autoOpenMcpAppsSuppressed = useMemo(() => (
    currentConversationId ? readAutoOpenSuppressed(currentConversationId) : false
  ), [currentConversationId, mcpAppAutoOpenSuppressionVersion]);
  const setAutoOpenMcpAppsSuppressed = useCallback((
    conversationId: string,
    suppressed: boolean,
  ) => {
    writeAutoOpenSuppressed(conversationId, suppressed);
    setMcpAppAutoOpenSuppressionVersion((version) => version + 1);
  }, []);
  const canvasTeardownsRef = useRef<Map<string, () => Promise<void>>>(new Map());
  const conversationTransitionGenerationRef = useRef(0);
  /**
   * Conversation selection is the parent-owned lifecycle boundary for canvas
   * Views. Start every teardown synchronously (which invalidates each bridge and
   * emits ui/resource-teardown), then key the next dock by owner id so callbacks
   * can never bleed across conversations. Explicit close/LRU paths additionally
   * keep the subtree mounted for the bounded acknowledgement window.
   */
  const setCurrentConversationId = useCallback((nextId: string | null) => {
    const transitionGeneration = conversationTransitionGenerationRef.current + 1;
    conversationTransitionGenerationRef.current = transitionGeneration;
    const previousId = currentConversationIdRef.current;
    if (previousId === nextId) {
      setCurrentConversationIdStored(nextId);
      return;
    }
    const prefix = previousId ? `${previousId}\u0000` : null;
    const teardowns = prefix
      ? [...canvasTeardownsRef.current.entries()]
          .filter(([key]) => key.startsWith(prefix))
          .map(([, callback]) => callback)
      : [];
    if (teardowns.length === 0) {
      currentConversationIdRef.current = nextId;
      setCurrentConversationIdStored(nextId);
      return;
    }

    // Keep the old subtree mounted until every View acknowledges
    // ui/resource-teardown or reaches its bounded one-second deadline. Rapid
    // selection changes are latest-wins and share each View's teardown promise.
    void Promise.allSettled(teardowns.map((callback) => callback())).then(() => {
      if (conversationTransitionGenerationRef.current !== transitionGeneration) return;
      currentConversationIdRef.current = nextId;
      setCurrentConversationIdStored(nextId);
    });
  }, [setCurrentConversationIdStored]);

  // Last flow the user MANUALLY picked in the flow selector (issue #134, item 6).
  // Persisted so a brand-new conversation defaults to it instead of always
  // falling back to the favorite/first flow.
  const [lastPickedFlowId, setLastPickedFlowId] = useLocalStorage<string | null>(
    StorageKey.LAST_PICKED_FLOW_ID,
    null
  );

  // State for ongoing chat completion requests (send/poll)
  const [isLoading, setIsLoading] = useState(false);
  // Which conversations currently have a run in flight. This is the per-conversation
  // source of truth for gating the input, so a run in one conversation no longer
  // disables the input of every other conversation (enables parallel use). It is
  // intentionally isolated from the single live-stream machinery (isLoading /
  // loadingConversationId), which still scopes the live indicator to the one
  // conversation being viewed.
  const [runningConvs, setRunningConvs] = useState<Set<string>>(new Set());
  const markConvRunning = useCallback((conversationId: string, running: boolean) => {
    if (!conversationId) return;
    setRunningConvs(prev => {
      if (running === prev.has(conversationId)) return prev;
      const next = new Set(prev);
      if (running) next.add(conversationId); else next.delete(conversationId);
      return next;
    });
  }, []);
  // Per-conversation FIFO queue of messages the user submitted while a run was
  // in flight (issue #177). Keyed by conversation id; drained one-at-a-time by
  // the drain effect once the conversation is idle and unblocked.
  const [queuedMessages, setQueuedMessages] = useState<QueueMap>({});
  // True while a queued message is being sent (one dequeue per idle window).
  const [queueDraining, setQueueDraining] = useState(false);
  // Keep this failure as a key so changing language also updates a visible
  // pending-input error. Its recovery belongs to the current input controls.
  const pendingInputErrorKeys = {
    'question-answer': 'chat.page.inputResponseFailed',
    'question-decline': 'chat.page.inputDeclineFailed',
    'elicitation-submit': 'chat.page.inputSubmitFailed',
    'elicitation-done': 'chat.page.inputDoneFailed',
    'elicitation-decline': 'chat.page.inputRefuseFailed',
    'elicitation-cancel': 'chat.page.inputCancelFailed',
  } as const;
  const [pendingInputErrorRevision, setPendingInputErrorRevision] = useState(0);
  const [error, setError] = useState<string | null>(null); // General error display
  const pendingInputErrorKey = Object.values(pendingInputErrorKeys).find(key => key === error);
  // Issue #383: normalized error (message + code/status/class/redacted
  // details) kept alongside `error` rather than replacing it, so this stays a
  // small additive diff across a ~5100-line file. `error` (the plain string)
  // keeps driving any existing consumer; `errorInfo` feeds ChatErrorDetails.
  const [errorInfo, setErrorInfo] = useState<NormalizedChatError | null>(null);
  // #216: the conversation-level docked MCP Apps canvas.
  const [canvasState, setCanvasState] = useState<CanvasState>(emptyCanvasState);
  const [canvasStateOwnerId, setCanvasStateOwnerId] = useState<string | null>(
    currentConversationId,
  );
  const [canvasDockLayout, setCanvasDockLayout] = useState<CanvasDockLayout>({
    placement: 'bottom',
    reservedWidth: 0,
    reservedHeight: 0,
  });
  const [subflowRecoveryOptions, setSubflowRecoveryOptions] = useKeyedState<SubflowRecoveryOptions | null>(
    detailedConversation?.status === 'error' ? detailedConversation.id : null,
    null,
  );
  const [subflowRecoveryScope, setSubflowRecoveryScope] = useState<SubflowRecoveryScope | null>(null);

  // Other states
  const [flows, setFlows] = useState<Flow[]>([]); // Use the Flow type from shared types
  const [requireApproval, setRequireApproval] = useState<boolean>(false);
  // The approval setting as last saved, and the queue of pending saves (#1284).
  const savedApprovalRef = useRef<{ conversationId: string | null; value: boolean }>({ conversationId: null, value: false });
  const approvalSaveChainRef = useRef<Promise<void>>(Promise.resolve());
  const approvalSaveAttemptRef = useRef(0);
  // Prevents double-clicking a model card from creating duplicate Quick Chats.
  const creatingQuickChatFromTargetRef = useRef(false);
  // Inline conversation-title rename (issue #134, item 2).
  const [isEditingTitle, setIsEditingTitle] = useState<boolean>(false);
  const [titleDraft, setTitleDraft] = useState<string>('');
  const [pendingToolCalls, setPendingToolCalls] = useState<OpenAI.ChatCompletionMessageFunctionToolCall[] | null>(null);
  const answeredToolCallIdsRef = useRef<Set<string>>(new Set());
  const [pendingElicitation, setPendingElicitation] = useState<PendingElicitation | null>(null);
  const [pendingQuestion, setPendingQuestion] = useState<PendingQuestion | null>(null);
  // Flow the user asked to switch an already-executed conversation to; a
  // confirmation dialog is shown before the switch is applied (Cancel discards).
  const [pendingFlowSwitch, setPendingFlowSwitch] = useState<string | null>(null);
  // Manually picked node for the NEXT message (the chat input's node picker).
  // null = automatic (follow the conversation). Cleared once a message is sent
  // with it, and on conversation switch.
  const [nodeOverride, setNodeOverride] = useState<string | null>(null);
  // Editing an existing message happens in the ChatInput (not inline in the
  // bubble). null = not editing. Carries the message id, the in-progress text,
  // and the picked process node.
  const [editingMessage, setEditingMessage] = useState<{ messageId: string; content: string; nodeId: string | null } | null>(null);
  const [preservedSwitchError, setPreservedSwitchError] = useState<{
    targetConversationId: string | null;
    message: string;
  } | null>(null);
  const [debuggerSessions, setDebuggerSessions] = useState<Record<string, {
    executeInDebugger: boolean;
    isDebugPaused: boolean;
    debugState: DebuggerStateView | null;
    debugSessionActive: boolean;
    debuggerRequested: boolean;
    debugAttaching: boolean;
    debugDetaching: boolean;
    breakpoints: string[];
  }>>({});
  const debuggerSessionsRef = useRef(debuggerSessions);
  useLayoutEffect(() => {
    debuggerSessionsRef.current = debuggerSessions;
  }, [debuggerSessions]);
  const updateConversationDebugger = useCallback((
    conversationId: string | null | undefined,
    updater:
      | Partial<{
          executeInDebugger: boolean;
          isDebugPaused: boolean;
          debugState: DebuggerStateView | null;
          debugSessionActive: boolean;
          debuggerRequested: boolean;
          debugAttaching: boolean;
          debugDetaching: boolean;
          breakpoints: string[];
        }>
      | ((current: {
          executeInDebugger: boolean;
          isDebugPaused: boolean;
          debugState: DebuggerStateView | null;
          debugSessionActive: boolean;
          debuggerRequested: boolean;
          debugAttaching: boolean;
          debugDetaching: boolean;
          breakpoints: string[];
        }) => {
          executeInDebugger: boolean;
          isDebugPaused: boolean;
          debugState: DebuggerStateView | null;
          debugSessionActive: boolean;
          debuggerRequested: boolean;
          debugAttaching: boolean;
          debugDetaching: boolean;
          breakpoints: string[];
        }),
  ) => {
    if (!conversationId) return;
    const emptySession = {
      executeInDebugger: false,
      isDebugPaused: false,
      debugState: null,
      debugSessionActive: false,
      debuggerRequested: false,
      debugAttaching: false,
      debugDetaching: false,
      breakpoints: [] as string[],
    };
    setDebuggerSessions((prev) => {
      const current = prev[conversationId] ?? emptySession;
      const next = typeof updater === 'function'
        ? updater(current)
        : { ...current, ...updater };
      if (
        next.executeInDebugger === current.executeInDebugger
        && next.isDebugPaused === current.isDebugPaused
        && next.debugState === current.debugState
        && next.debugSessionActive === current.debugSessionActive
        && next.debuggerRequested === current.debuggerRequested
        && next.debugAttaching === current.debugAttaching
        && next.debugDetaching === current.debugDetaching
        && next.breakpoints === current.breakpoints
      ) {
        return prev;
      }
      return { ...prev, [conversationId]: next };
    });
  }, []);
  const activeDebuggerSession = currentConversationId
    ? (debuggerSessions[currentConversationId] ?? {
        executeInDebugger: false,
        isDebugPaused: false,
        debugState: null,
        debugSessionActive: false,
        debuggerRequested: false,
        debugAttaching: false,
        debugDetaching: false,
        breakpoints: [] as string[],
      })
    : {
        executeInDebugger: false,
        isDebugPaused: false,
        debugState: null,
        debugSessionActive: false,
        debuggerRequested: false,
        debugAttaching: false,
        debugDetaching: false,
        breakpoints: [] as string[],
      };
  const executeInDebugger = activeDebuggerSession.executeInDebugger;
  const debugState = activeDebuggerSession.debugState;
  const debugSessionActive = activeDebuggerSession.debugSessionActive;
  const debuggerRequested = activeDebuggerSession.debuggerRequested;
  const debugAttaching = activeDebuggerSession.debugAttaching;
  const debugDetaching = activeDebuggerSession.debugDetaching;
  const breakpoints = activeDebuggerSession.breakpoints;
  // The debugger publishes its selected trace row, while the regular chat owns
  // presentation of that row's exact model-facing conversation.
  const [debuggerSelectedStepIndex, setDebuggerSelectedStepIndex] = useState<number>(-1);
  const [debuggerModelCallIndex, setDebuggerModelCallIndex] = useState<number>(0);
  const [transcriptView, setTranscriptView] = useState<'chat' | 'wire'>('chat');
  // Normal-chat preview selection is deliberately independent from debugger
  // steps and the next-run node override.
  const [selectedPreviewNodeId, setSelectedPreviewNodeId] = useState<string | null>(null);
  const [wirePreview, setWirePreview] = useState<WirePreviewResponse | null>(null);
  const [wirePreviewLoading, setWirePreviewLoading] = useState(false);
  const [wirePreviewError, setWirePreviewError] = useState<string | null>(null);
  const [wirePreviewRetry, setWirePreviewRetry] = useState(0);
  const wirePreviewAbortRef = useRef<AbortController | null>(null);
  const wirePreviewRequestRef = useRef(0);
  // Durable, exact provider dispatches. The lightweight index drives the rail;
  // the selected sidecar supplies both its historical Chat render and Model Input.
  const [modelTurns, setModelTurns] = useState<ModelTurnIndexEntry[]>([]);
  const [selectedModelTurnId, setSelectedModelTurnId] = useState<string | null>(null);
  const [modelTurnSnapshot, setModelTurnSnapshot] = useState<ModelTurnView | null>(null);
  const [modelTurnLoading, setModelTurnLoading] = useState(false);
  const [modelTurnError, setModelTurnError] = useState<string | null>(null);
  const [modelTurnRetry, setModelTurnRetry] = useState(0);
  // This diagnostic sub-view belongs to the inspector, not an individual dot.
  // Keeping it here preserves the choice while a different snapshot loads.
  const [modelTurnInspectorTab, setModelTurnInspectorTab] = useState<ModelTurnInspectorTab>('wire');
  const [modelTurnFollowLive, setModelTurnFollowLive] = useState(true);
  const [unseenModelTurnCount, setUnseenModelTurnCount] = useState(0);
  const modelTurnFollowLiveRef = useRef(true);
  const modelTurnDetailCacheRef = useRef(new ModelTurnDetailCache());
  const modelTurnIdsRef = useRef(new Set<string>());
  const modelTurnsRef = useRef<ModelTurnIndexEntry[]>([]);
  // Armed for the next message per conversation: the final reply of a run
  // started before the arming must not disarm it (#577).
  const debuggerArmedConversationIdsRef = useRef<Set<string>>(new Set());
  const debugStepInFlightConversationIdsRef = useRef<Set<string>>(new Set());
  const runRequestsRef = useRef(new RunRequests());

  // User-resizable debugger panel width in px (0 = default 50%). Persisted so
  // the preferred split survives reloads. Adjusted by dragging the divider
  // between the chat and the debugger.
  const [debuggerWidth, setDebuggerWidth] = useState<number>(() => {
    if (typeof window === 'undefined') return 0;
    const saved = Number(window.localStorage.getItem('flujo-debugger-width'));
    return Number.isFinite(saved) && saved > 0 ? saved : 0;
  });
  // Whether the debugger is shown in the large full-screen modal layout instead
  // of the docked side panel (issue #162). Persisted so the preference survives
  // reloads, like the docked width.
  const [debuggerExpanded, setDebuggerExpanded] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    return window.localStorage.getItem('flujo-debugger-expanded') === '1';
  });
  useEffect(() => {
    if (typeof window !== 'undefined') {
      window.localStorage.setItem('flujo-debugger-expanded', debuggerExpanded ? '1' : '0');
    }
  }, [debuggerExpanded]);

  useKeyChange(currentConversationId, () => {
    setTranscriptView('chat');
    setDebuggerSelectedStepIndex(-1);
    setDebuggerModelCallIndex(0);
    setSelectedPreviewNodeId(null);
    setWirePreview(null);
    setWirePreviewLoading(false);
    setWirePreviewError(null);
    setModelTurns([]);
    setSelectedModelTurnId(null);
    setModelTurnSnapshot(null);
    setModelTurnLoading(false);
    setModelTurnError(null);
    setModelTurnRetry(0);
    setModelTurnFollowLive(true);
    setUnseenModelTurnCount(0);
  });
  useEffect(() => {
    wirePreviewAbortRef.current?.abort();
    wirePreviewRequestRef.current += 1;
    modelTurnFollowLiveRef.current = true;
    modelTurnDetailCacheRef.current.clear();
    modelTurnIdsRef.current.clear();
    modelTurnsRef.current = [];
  }, [currentConversationId]);

  useKeyChange(Boolean(debugState), () => {
    if (debugState) return;
    setTranscriptView('chat');
    setDebuggerSelectedStepIndex(-1);
    setDebuggerModelCallIndex(0);
  });

  useEffect(() => {
    if (!currentConversationId) return;
    const controller = new AbortController();
    void chatService.getModelTurns(currentConversationId, { signal: controller.signal })
      .then(({ turns }) => {
        if (controller.signal.aborted) return;
        const mergedById = new Map(turns.map(turn => [turn.id, turn]));
        for (const turn of modelTurnsRef.current) mergedById.set(turn.id, turn);
        const merged = [...mergedById.values()].sort((a, b) => a.timestamp - b.timestamp);
        modelTurnsRef.current = merged;
        modelTurnIdsRef.current = new Set(merged.map(turn => turn.id));
        setModelTurns(merged);
        if (modelTurnFollowLiveRef.current) {
          const last = merged[merged.length - 1];
          setSelectedModelTurnId(last?.id ?? null);
          setUnseenModelTurnCount(0);
        }
      })
      .catch(error => {
        if (controller.signal.aborted) return;
        log.warn('Could not load model-turn timeline', error);
      });
    return () => controller.abort();
  }, [currentConversationId]);

  // Executed-steps panel (issue #213): a hideable, resizable side panel that
  // renders the current conversation's flow and highlights the executed path.
  // Both preferences are UI-level (not per-conversation), so visibility/width
  // naturally persist when switching between conversations and across reloads.
  const [workflowPanelVisible, setWorkflowPanelVisible] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    return window.localStorage.getItem('flujo-workflow-panel-visible') === '1';
  });
  useEffect(() => {
    if (typeof window !== 'undefined') {
      window.localStorage.setItem('flujo-workflow-panel-visible', workflowPanelVisible ? '1' : '0');
    }
  }, [workflowPanelVisible]);
  const [workflowPanelWidth, setWorkflowPanelWidth] = useState<number>(() => {
    if (typeof window === 'undefined') return 320;
    const saved = Number(window.localStorage.getItem('flujo-workflow-panel-width'));
    return Number.isFinite(saved) && saved > 0 ? saved : 320;
  });
  // Delta-based resize so the width is correct regardless of the panel's
  // position in the flex row (it may sit left of the debugger dock).
  const startWorkflowResize = useCallback((e: React.PointerEvent) => {
    e.preventDefault();
    const startX = e.clientX;
    let startWidth = 0;
    setWorkflowPanelWidth(w => { startWidth = w; return w; });
    const previousUserSelect = document.body.style.userSelect;
    const previousCursor = document.body.style.cursor;
    document.body.style.userSelect = 'none';
    document.body.style.cursor = 'col-resize';
    const onMove = (ev: PointerEvent) => {
      // Dragging the divider left (clientX decreases) grows the panel.
      const width = Math.min(
        Math.max(startWidth + (startX - ev.clientX), 240),
        Math.round(window.innerWidth * 0.7)
      );
      setWorkflowPanelWidth(width);
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      document.body.style.userSelect = previousUserSelect;
      document.body.style.cursor = previousCursor;
      setWorkflowPanelWidth(w => {
        if (w > 0) window.localStorage.setItem('flujo-workflow-panel-width', String(Math.round(w)));
        return w;
      });
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  }, []);

  const startDebuggerResize = useCallback((e: React.PointerEvent) => {
    e.preventDefault();
    const previousUserSelect = document.body.style.userSelect;
    const previousCursor = document.body.style.cursor;
    document.body.style.userSelect = 'none'; // no text selection while dragging
    document.body.style.cursor = 'col-resize';
    const onMove = (ev: PointerEvent) => {
      // The debugger panel is flush right, so its width is the distance from
      // the pointer to the right window edge (clamped to sane bounds).
      const width = Math.min(
        Math.max(window.innerWidth - ev.clientX, 360),
        Math.round(window.innerWidth * 0.85)
      );
      setDebuggerWidth(width);
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      document.body.style.userSelect = previousUserSelect;
      document.body.style.cursor = previousCursor;
      setDebuggerWidth(w => {
        if (w > 0) window.localStorage.setItem('flujo-debugger-width', String(Math.round(w)));
        return w;
      });
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  }, []);

  // User-resizable conversation-list sidebar width in px. Persisted so the
  // preferred width survives reloads. Adjusted by dragging the divider between
  // the sidebar and the main chat area (mirrors the debugger-resize pattern).
  const [sidebarWidth, setSidebarWidth] = useState<number>(() => {
    if (typeof window === 'undefined') return 300; // SSR-safe default (= old hardcoded width)
    const saved = Number(window.localStorage.getItem('flujo-chat-sidebar-width'));
    return Number.isFinite(saved) && saved > 0 ? saved : 300;
  });
  // Whether the sidebar is collapsed (hidden). Persisted across reloads.
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    return window.localStorage.getItem('flujo-chat-sidebar-collapsed') === '1';
  });
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);
  const effectiveSidebarCollapsed = isCompactLayout ? !mobileSidebarOpen : sidebarCollapsed;
  const toggleSidebarCollapsed = useCallback(() => {
    if (isCompactLayout) {
      setMobileSidebarOpen(open => !open);
      return;
    }
    setSidebarCollapsed(prev => {
      const next = !prev;
      if (typeof window !== 'undefined') {
        window.localStorage.setItem('flujo-chat-sidebar-collapsed', next ? '1' : '0');
      }
      return next;
    });
  }, [isCompactLayout]);
  const selectSidebarConversation = useStableCallback((conversationId: string) => {
    setCurrentConversationId(conversationId);
    if (isCompactLayout) setMobileSidebarOpen(false);
  });
  const startSidebarResize = useCallback((e: React.PointerEvent) => {
    e.preventDefault();
    const previousUserSelect = document.body.style.userSelect;
    const previousCursor = document.body.style.cursor;
    document.body.style.userSelect = 'none'; // no text selection while dragging
    document.body.style.cursor = 'col-resize';
    const onMove = (ev: PointerEvent) => {
      // The sidebar is flush left, so its width is the distance from the left
      // window edge to the pointer (clamped to sane bounds).
      const width = Math.min(Math.max(ev.clientX, 220), 560);
      setSidebarWidth(width);
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      document.body.style.userSelect = previousUserSelect;
      document.body.style.cursor = previousCursor;
      setSidebarWidth(w => {
        if (w > 0) window.localStorage.setItem('flujo-chat-sidebar-width', String(Math.round(w)));
        return w;
      });
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  }, []);

  // Live execution stats, driven by the SSE event stream while a run is active.
  const [liveStats, setLiveStats] = useState<LiveRunStats | null>(null);
  // Issue #400: the server hit a bounded provider session/rate limit and is
  // WAITING before it replays the same model call. Carries the owning
  // conversation so a background run can never paint a countdown onto whatever
  // conversation is on screen. The deadline is absolute (server clock); the UI
  // only counts down to it and NEVER re-sends anything itself.
  const [retryWait, setRetryWait] = useState<
    { conversationId: string; attempt: number; maxAttempts?: number; retryAt: number } | null
  >(null);
  const [sdkStatus, setSdkStatus] = useState<ModelStatusLineState | null>(null);
  // Live node/resource activity (Tier 3): which nodes/artifacts the run is
  // touching RIGHT NOW, for canvas highlighting in the debugger. Entries decay
  // by age (LIVE_HIGHLIGHT_TTL_MS); pruned on each event application.
  const [liveActivity, setLiveActivity] = useState<LiveActivity>(EMPTY_LIVE_ACTIVITY);
  // Ordered, bounded source events for the visual debugger's subflow frame
  // model. The existing SSE consumer remains the only network subscription.
  const [debuggerEvents, setDebuggerEvents] = useState<ExecutionEvent[]>([]);
  // Per-child progress rows for Subflow job queues (issue #157). Pure
  // reducer state rebuilt from the SSE replay (from seq 0) on re-attach.
  const [liveLanes, setLiveLanes] = useState<LiveLanes>(EMPTY_LIVE_LANES);
  // Run-scoped `todo` list (issue #259): the full current checklist from the
  // latest `todo:update` SSE event, rebuilt from the bus replay on re-attach.
  const [currentTodos, setCurrentTodos] = useState<TodoEventItem[]>([]);
  // Node ids seen in the `node:enter` SSE stream, accumulated for the whole
  // conversation (issue #243). The other executed-path sources only cover
  // Process nodes; this stream covers EVERY node type, so it is what makes
  // start/finish/mcp/signal nodes light up green in the Executed-Steps panel.
  // Deliberately NOT cleared on run:done (it is the persistent post-run record)
  // — only reset when the viewed conversation changes (see effect below).
  const [sseVisitedNodeIds, setSseVisitedNodeIds] = useState<Set<string>>(new Set());
  // Which conversation currently has an active run (so the live indicator only
  // shows for the conversation being viewed, not for background runs).
  const [loadingConversationId, setLoadingConversationId] = useState<string | null>(null);

  // Refs
  const openaiRef = useRef<OpenAI | null>(null);
  const pollingIntervalRef = useRef<NodeJS.Timeout | null>(null);
  const stopPolling = () => {
    if (pollingIntervalRef.current) {
      log.debug('Stopping polling interval');
      clearInterval(pollingIntervalRef.current);
      pollingIntervalRef.current = null;
    }
  };
  const eventSourceRef = useRef<EventSource | null>(null);
  const eventStreamConversationIdRef = useRef<string | null>(null);
  const eventStreamGenerationRef = useRef(0);
  // After the server resets a stream, reconnect a few seconds later from this position.
  const [streamRecovery, setStreamRecovery] = useState<{
    conversationId: string;
    nextSeq: number;
    generation: number;
  } | null>(null);
  // The debugger toggle is defined before handleDebugClose (it is handed to the
  // composer); this ref lets it call the latest close/detach implementation.
  const handleDebugCloseRef = useRef<(() => Promise<void>) | null>(null);
  // Highest event seq applied, for ordering + dedupe across SSE reconnects.
  const lastSeqRef = useRef<number>(-1);
  const lastEventAtRef = useRef(0);
  // The conversation whose current run the server has confirmed: it sent an
  // event of that run, or reported it running when the page joined. A run this
  // page has only just asked for is not confirmed until its first event.
  const serverConfirmedRunRef = useRef<string | null>(null);
  const missedRunEndCheckRef = useRef(false);
  const pendingInputPositionRef = useRef<{ conversationId: string | null; seq: number }>({ conversationId: null, seq: -1 });
  const pendingInputSnapshotGenerationRef = useRef(0);
  const mcpAppContextsByConversationRef = useRef<Map<string, McpAppModelContextMap>>(
    new Map(),
  );
  useEffect(() => {
    currentConversationIdRef.current = currentConversationId;
  }, [currentConversationId]);
  // Conversations that exist only in this client (a split that hasn't been sent
  // yet): the periodic list refresh must not wipe them, and detail fetches for
  // them would 404. Ids drop out as soon as the backend starts returning them.
  const localOnlyConversationIdsRef = useRef(new LocalOnlyConversationIds());
  const unseededSplitTranscriptIdsRef = useRef<Set<string>>(new Set());
  const subscribeLocalOnlyConversations = useCallback(
    (listener: () => void) => localOnlyConversationIdsRef.current.subscribe(listener),
    [],
  );
  const readLocalOnlyConversationCount = useCallback(() => localOnlyConversationIdsRef.current.size, []);
  const localOnlyConversationCount = useSyncExternalStore(
    subscribeLocalOnlyConversations,
    readLocalOnlyConversationCount,
    readLocalOnlyConversationCount,
  );
  // Silent sidebar refreshes share one request. If an event arrives while that
  // request is in flight, coalesce all such events into one trailing refresh
  // rather than overlapping list scans or losing the latest state.
  const silentListRefreshInFlightRef = useRef<Promise<void> | null>(null);
  const silentListRefreshQueuedRef = useRef(false);
  // Conversations whose DELETE is in flight: a list refresh racing the delete
  // must not re-add them to the sidebar.
  const pendingDeleteIdsRef = useRef<Set<string>>(new Set());
  // Conversations the user just Stopped. A cancelled run ends server-side as
  // status 'error' with the message "Execution cancelled by user.", and the
  // in-flight completion promise rejects into the generic catch — which would
  // otherwise flash a scary "API Error: 500 Model execution failed" banner for
  // what was a deliberate Stop. This marker lets the send/edit/respond catches
  // suppress that, and drives a neutral "stopped" banner instead. Cleared when a
  // fresh run starts on the conversation (run:start / a new send).
  const stoppedConversationIdsRef = useRef<Set<string>>(new Set());
  // Mirror in state so the render reacts (a ref mutation alone wouldn't).
  const [stoppedConversationIds, setStoppedConversationIds] = useState<Set<string>>(new Set());
  const markConversationStopped = useCallback((conversationId: string, stopped: boolean) => {
    if (!conversationId) return;
    if (stopped) stoppedConversationIdsRef.current.add(conversationId);
    else stoppedConversationIdsRef.current.delete(conversationId);
    setStoppedConversationIds(new Set(stoppedConversationIdsRef.current));
  }, []);

  // --- Stick-to-bottom (chat autoscroll) ---
  // The messages area (rendered below) is the single scroll container. We keep it
  // pinned to the bottom as content streams in — but only while the user is
  // already at the bottom. Once they scroll up to read, we stop yanking them down
  // and surface a "jump to latest" button instead. (This replaces the old
  // new-message-only scrollIntoView in ChatMessages, which had no position
  // awareness and did not follow in-place streaming updates.)
  // Scroll navigation (#376): the hook owns the container ref, the sticky
  // autoscroll flag, the mobile auto-hide timer and the three chat actions
  // (top of the loaded window / beginning of the last message / latest).
  const [windowPinToTailKey, setWindowPinToTailKey] = useState(0);
  const [windowPinToHeadKey, setWindowPinToHeadKey] = useState(0);
  const handleWindowScrollToTop = useCallback(() => {
    setWindowPinToHeadKey((key) => key + 1);
  }, []);
  const handleWindowJumpToLatest = useCallback(() => {
    setWindowPinToTailKey((key) => key + 1);
  }, []);
  const chatScrollNav = useChatScrollNav({
    conversationId: currentConversationId,
    messages: detailedConversation?.messages,
    onScrollToTop: handleWindowScrollToTop,
    onJumpToLatest: handleWindowJumpToLatest,
  });
  // Mirror of the conversation whose run we are currently tracking, so the
  // re-attach effect can tell "already tracking" from "needs re-attach" without
  // taking loadingConversationId as a dependency (which would re-fire the effect
  // as soon as it sets it). Declared before the re-attach effect so its sync
  // runs first within a commit.
  const loadingConversationIdRef = useRef<string | null>(null);
  useEffect(() => {
    loadingConversationIdRef.current = loadingConversationId;
  }, [loadingConversationId]);

  // --- Effects ---

  // Initialize OpenAI client
  useEffect(() => {
    openaiRef.current = createSameOriginChatClient(window.location.origin);
  }, []);

  // Load available flows on mount
  useEffect(() => {
    const loadFlows = async () => {
      log.debug('Loading flows');
      try {
        const loadedFlows = await flowService.loadFlows();
        setFlows(loadedFlows);
      } catch (error) {
        log.error('Error loading flows:', error);
        // Optionally set an error state for flows
      }
    };
    loadFlows();
  }, []);

  // Fetch conversation list from backend on mount
  const fetchConversations = useCallback((
    selectIdAfterFetch?: string | null,
    options?: { silent?: boolean }
  ): Promise<void> => {
    // `silent` refreshes the list in place (e.g. after a background run finishes
    // to pick up the server-generated title) without flashing the loading
    // spinner or wiping the sidebar on a transient error.
    const silent = options?.silent ?? false;
    const run = async (): Promise<void> => {
      log.debug('Fetching conversation list from backend', { silent });
      if (!silent) {
        setIsLoadingHistory(true);
        setHistoryError(null);
      }
      let fetchedList: ConversationListItem[] = [];
      let fetchFailed = false;
      try {
        const targetCount = silent
          ? Math.max(SIDEBAR_PAGE_SIZE, loadedServerConversationCountRef.current)
          : SIDEBAR_PAGE_SIZE;
        let page = await chatService.listConversationPage({
          limit: Math.min(200, targetCount),
          pinnedIds: readWorkspaceUiPreference<string[]>(CONVERSATION_PINS_PREFERENCE, []),
        });
        const pinnedItems = page.pinnedItems ?? [];
        const serverItems = [...page.items];
        while (serverItems.length < targetCount && page.nextCursor) {
          page = await chatService.listConversationPage({
            limit: Math.min(200, targetCount - serverItems.length),
            cursor: page.nextCursor,
          });
          serverItems.push(...page.items);
        }
        fetchedList = [...new Map([...pinnedItems, ...serverItems].map(item => [item.id, item])).values()]
          // Never re-add a conversation whose DELETE is still in flight.
          .filter(c => !pendingDeleteIdsRef.current.has(c.id))
          .sort((a, b) => (b.lastUserMessageAt ?? b.updatedAt) - (a.lastUserMessageAt ?? a.updatedAt));
        loadedServerConversationCountRef.current = serverItems.length;
        updateConversationPagination({
          total: page.total,
          hasMore: page.hasMore,
          nextCursor: page.nextCursor,
        });
        // Anything the backend returns is no longer client-only.
        for (const c of fetchedList) localOnlyConversationIdsRef.current.delete(c.id);
        setConversationList(prev => {
          // Preserve client-only conversations (an unsent split) — the server
          // list can't contain them yet.
          const localOnly = prev.filter(c => localOnlyConversationIdsRef.current.has(c.id));
          // A selected older row can be displaced from the refreshed prefix by
          // new conversations. Keep it reachable until the user changes pages;
          // a later page merge deduplicates it by id.
          const selected = prev.find(c =>
            c.id === currentConversationIdRef.current
            && !localOnlyConversationIdsRef.current.has(c.id)
            && !fetchedList.some(item => item.id === c.id)
          );
          const next = [...localOnly, ...fetchedList, ...(selected ? [selected] : [])]
            .sort((a, b) => (b.lastUserMessageAt ?? b.updatedAt) - (a.lastUserMessageAt ?? a.updatedAt));
          // Keep the previous array identity when nothing changed, so a silent
          // refresh doesn't re-render the sidebar for no reason.
          return sameConversationLists(prev, next) ? prev : next;
        });
        log.info(`Fetched ${fetchedList.length} conversations for the list`);
      } catch (err) {
        fetchFailed = true;
        log.error('Error fetching conversation list:', err);
        if (!silent) {
          setHistoryError(t('chat.page.historyLoadFailed'));
          setConversationList([]); // Clear list on error
          loadedServerConversationCountRef.current = 0;
          updateConversationPagination({ total: 0, hasMore: false });
        }
      } finally {
        if (!silent) setIsLoadingHistory(false);

        // A silent refresh must never change the current selection.
        if (silent || fetchFailed) {
          return;
        }

        // --- Auto-selection logic ---
        // Read the live selection from the ref to avoid acting on a stale value
        // captured when this callback was memoized.
        const idToSelect = selectIdAfterFetch !== undefined ? selectIdAfterFetch : currentConversationIdRef.current;

        const liveSelection = currentConversationIdRef.current;
        // Client-only conversations (unsent splits) count as existing too.
        const idExists = (id: string) =>
          fetchedList.some(c => c.id === id) || localOnlyConversationIdsRef.current.has(id);
        if (idToSelect && (idExists(idToSelect) || selectIdAfterFetch === undefined)) {
           // If the intended ID exists in the new list, ensure it's selected
           if (idToSelect !== liveSelection) {
              log.debug(`Setting currentConversationId to ${idToSelect} after fetch/operation.`);
              setCurrentConversationId(idToSelect);
           }
        } else if (fetchedList.length > 0) {
           // If intended ID is invalid or null, select the most recent
           const mostRecentId = fetchedList[0].id;
           if (mostRecentId !== liveSelection) {
              log.debug(`Selecting most recent conversation ${mostRecentId} after fetch/operation.`);
              setCurrentConversationId(mostRecentId);
           }
        } else {
           // No backend conversations left. Don't clear a selection pointing at a
           // client-only conversation (an unsent split).
           if (liveSelection !== null && !localOnlyConversationIdsRef.current.has(liveSelection)) {
              log.debug('No conversations available after fetch/operation, clearing selection.');
              setCurrentConversationId(null);
           }
        }
      }
    };

    if (!silent) return run();

    if (silentListRefreshInFlightRef.current) {
      silentListRefreshQueuedRef.current = true;
      return silentListRefreshInFlightRef.current;
    }

    const drainRefreshes = async () => {
      do {
        silentListRefreshQueuedRef.current = false;
        await run();
      } while (silentListRefreshQueuedRef.current);
    };
    const trackedRequest = drainRefreshes().finally(() => {
      if (silentListRefreshInFlightRef.current === trackedRequest) {
        silentListRefreshInFlightRef.current = null;
      }
    });
    silentListRefreshInFlightRef.current = trackedRequest;
    return trackedRequest;
  }, [setCurrentConversationId, t, updateConversationPagination]); // Include dependencies that affect auto-selection logic if needed

  const loadMoreConversations = useCallback(async (): Promise<void> => {
    const cursor = conversationPaginationRef.current.nextCursor;
    if (!cursor || isLoadingMoreHistory) return;
    setIsLoadingMoreHistory(true);
    try {
      const page = await chatService.listConversationPage({
        limit: SIDEBAR_PAGE_SIZE,
        cursor,
      });
      const incoming = page.items.filter(c => !pendingDeleteIdsRef.current.has(c.id));
      setConversationList(prev => {
        const byId = new Map(prev.map(item => [item.id, item]));
        for (const item of incoming) byId.set(item.id, item);
        const next = [...byId.values()]
          .sort((a, b) => (b.lastUserMessageAt ?? b.updatedAt) - (a.lastUserMessageAt ?? a.updatedAt));
        return sameConversationLists(prev, next) ? prev : next;
      });
      loadedServerConversationCountRef.current += incoming.filter(
        item => !localOnlyConversationIdsRef.current.has(item.id),
      ).length;
      updateConversationPagination({
        total: page.total,
        hasMore: page.hasMore,
        nextCursor: page.nextCursor,
      });
    } catch (error) {
      log.error('Could not load the next conversation page', error);
      setHistoryError(t('chat.page.historyLoadFailed'));
    } finally {
      setIsLoadingMoreHistory(false);
    }
  }, [isLoadingMoreHistory, t, updateConversationPagination]);

  const loadAllConversations = useCallback(async (): Promise<ConversationListItem[]> => {
    const fetched = (await chatService.listAllConversationPages())
      .filter(c => !pendingDeleteIdsRef.current.has(c.id))
      .sort((a, b) => (b.lastUserMessageAt ?? b.updatedAt) - (a.lastUserMessageAt ?? a.updatedAt));
    loadedServerConversationCountRef.current = fetched.length;
    updateConversationPagination({ total: fetched.length, hasMore: false });
    const localOnly = conversationList.filter(c => localOnlyConversationIdsRef.current.has(c.id));
    const merged = [...localOnly, ...fetched]
      .sort((a, b) => (b.lastUserMessageAt ?? b.updatedAt) - (a.lastUserMessageAt ?? a.updatedAt));
    setConversationList(prev => sameConversationLists(prev, merged) ? prev : merged);
    return merged;
  }, [conversationList, updateConversationPagination]);

  useEffect(() => {
    // Fetch initial list on mount
    fetchConversations();
  }, []); // Empty array ensures this runs only once on mount

  // Keep the sidebar live from the server's filtered global lifecycle stream
  // (sidebarRefresh.ts says how often and when it pauses).
  useEffect(() => startSidebarRefresh({
    refresh: () => fetchConversations(undefined, { silent: true }),
    subscribe: (handlers) => chatService.subscribeToSidebarEvents(handlers),
  }), [fetchConversations]);

  const hydratePendingInputs = useCallback((id: string, snapshot: PendingInputSnapshot | undefined, generation: number) => {
    if (!snapshot || generation !== pendingInputSnapshotGenerationRef.current || stoppedConversationIdsRef.current.has(id)) return;
    const position = pendingInputPositionRef.current;
    const lastInputSeq = position.conversationId === id ? position.seq : -1;
    if (!shouldHydratePendingInputs(currentConversationIdRef.current, id, snapshot.nextSeq, lastInputSeq)) return;
    pendingInputPositionRef.current = { conversationId: id, seq: snapshot.nextSeq - 1 };
    setPendingQuestion(snapshot.questions.at(-1) ?? null);
    setPendingElicitation(snapshot.elicitations.at(-1) ?? null);
    // A running agent or sub-flow waiting on a tool decision has no saved pause
    // to rebuild the card from, so the snapshot carries its calls (#1284).
    if (snapshot.toolCalls?.length) setPendingToolCalls(unansweredToolCalls(snapshot.toolCalls, answeredToolCallIdsRef.current));
  }, []);

  const refreshPendingInputs = useCallback(async (id: string) => {
    if (currentConversationIdRef.current !== id) return;
    const generation = pendingInputSnapshotGenerationRef.current;
    try {
      const conversation = await chatService.getConversation(id, { messageLimit: 1 });
      hydratePendingInputs(id, conversation.pendingInputs, generation);
    } catch (error) {
      log.warn('Failed to refresh pending conversation input', { conversationId: id, error });
    }
  }, [hydratePendingInputs]);

  // Keep selection effects tied to the conversation ID. A language change
  // must not reset live question/form cards and discard their unsent drafts.
  const fetchDetailedConversation = useStableCallback(async (id: string) => {
    // Client-only conversations (an unsent split) don't exist on the backend;
    // fetching would 404 and clobber the locally-set detailed view.
    if (localOnlyConversationIdsRef.current.has(id)) {
      log.debug('Skipping detail fetch for client-only conversation', { conversationId: id });
      return;
    }
    // Only the VIEWED conversation renders details. A caller reconciling a
    // background conversation (its run finished while another one is on
    // screen) must not blank the on-screen messages — the setters below run
    // before the stale-response guard could catch it. The sidebar summary is
    // all a background conversation needs, so refresh the list instead.
    if (currentConversationIdRef.current !== id) {
      log.debug('Detail fetch requested for non-viewed conversation; refreshing list instead', { conversationId: id });
      fetchConversations(undefined, { silent: true });
      return;
    }
    log.debug('Fetching detailed conversation', { conversationId: id });
    const inputSnapshotGeneration = pendingInputSnapshotGenerationRef.current;
    setIsLoadingDetails(true);
    setDetailsError(null);
    // Do NOT eagerly null out detailedConversation here (#221): clearing it
    // before the fetch resolves creates a gap where any optimistic user bubble
    // pushed by the drain effect is lost. We replace it atomically below once
    // the server response arrives.
    try {
      // Hydrate from the materialized state snapshot. Durable JSONL history is
      // loaded only when the user explicitly asks for it.
      const conversation = await chatService.getConversation(id, {
        messageLimit: CHAT_HYDRATION_MESSAGE_LIMIT,
      });

      // Guard against an out-of-order response: if the user switched to a
      // different conversation while this request was in flight, a late reply
      // must not clobber the newer selection's view.
      if (currentConversationIdRef.current !== id) {
        log.debug('Discarding stale detailed conversation response', {
          fetchedId: id,
          currentId: currentConversationIdRef.current,
        });
        return;
      }

      if (
        conversation.mcpAppContexts !== undefined
        && !mcpAppContextsByConversationRef.current.has(id)
      ) {
        mcpAppContextsByConversationRef.current.set(
          id,
          { ...conversation.mcpAppContexts },
        );
      }
      setDetailedConversation(conversation);
      hydratePendingInputs(id, conversation.pendingInputs, inputSnapshotGeneration);
      // After a reload or a restart no live stream can show this prompt again, and
      // without it the person can only stop the run. A decision already on its way
      // keeps the prompt closed.
      if (conversation.status === 'awaiting_tool_approval' && conversation.pendingToolCalls?.length
        && loadingConversationIdRef.current !== id) {
        setPendingToolCalls(unansweredToolCalls(conversation.pendingToolCalls, answeredToolCallIdsRef.current));
      }
      // Issue #383 (gap 2): rehydrate the error message + code from the
      // server so it survives a reload or re-selecting an older errored
      // conversation from the sidebar — previously only a live SSE `error`
      // event ever populated this.
      if (conversation.status === 'error' && !isStoppedConversation(conversation) && conversation.lastError) {
        setErrorInfo(conversation.lastError);
      } else {
        setErrorInfo(null);
      }
      // Reconcile the sidebar summary with server truth. The backend derives a
      // title from the first user message during a run, but completion/SSE
      // responses don't echo it — without this the list keeps showing
      // "New Conversation" until a full reload.
      setConversationList(prevList =>
        prevList.map(c =>
          c.id === id
            ? {
                ...c,
                title: conversation.title,
                flowId: conversation.flowId,
                personaId: conversation.personaId,
                activityId: conversation.activityId,
                behaviorRevisionId: conversation.behaviorRevisionId,
                updatedAt: conversation.updatedAt,
                // Status too — without it the sidebar dot for the viewed
                // conversation stayed stale (e.g. 'running' after completion).
                status: conversation.status ?? c.status,
                recovery: conversation.recovery ?? c.recovery,
              }
            : c
        ).sort((a, b) => (b.lastUserMessageAt ?? b.updatedAt) - (a.lastUserMessageAt ?? a.updatedAt))
      );
      log.info('Fetched detailed conversation successfully', { conversationId: id });
      return conversation.status;
    } catch (err: unknown) { // Use any for error checking
       log.error('Error fetching detailed conversation:', { conversationId: id, err });
       // Ignore errors for a selection that is no longer current.
       if (currentConversationIdRef.current !== id) return;
       if (err instanceof ChatApiError && err.status === 404) {
          setDetailsError(t('chat.page.conversationNotFound', { id }));
          // Clear the invalid selection and refresh the list
          setCurrentConversationId(null);
          fetchConversations(); // Refresh list and auto-select valid one
       } else {
          setDetailsError(t('chat.page.detailsLoadFailed', { id }));
       }
      setDetailedConversation(null);
    } finally {
      // Only clear the loading flag if this fetch still owns the view; otherwise
      // a newer in-flight fetch manages its own loading state.
      if (currentConversationIdRef.current === id) {
        setIsLoadingDetails(false);
      }
    }
  });

  const detailedConversationRef = useRef<Conversation | null>(detailedConversation);
  useLayoutEffect(() => {
    detailedConversationRef.current = detailedConversation;
  }, [detailedConversation]);
  const transcriptFetchInFlightRef = useRef<{
    conversationId: string;
    full: boolean;
    token: symbol;
    promise: Promise<Conversation | null>;
  } | null>(null);

  const mergeFetchedTranscript = useCallback((
    id: string,
    fetched: Conversation,
    mode: 'prepend-chunk' | 'full',
  ): Conversation | null => {
    let nextConversation: Conversation | null = null;
    setDetailedConversation((current) => {
      if (!current || current.id !== id) return current;
      const liveById = new Map(current.messages.map((message) => [message.id, message]));
      let merged: ChatMessage[];
      if (mode === 'prepend-chunk') {
        const currentIds = new Set(current.messages.map((message) => message.id));
        const prepended = fetched.messages
          .filter((message) => !currentIds.has(message.id))
          .map((message) => liveById.get(message.id) ?? message);
        merged = [...prepended, ...current.messages];
      } else {
        merged = fetched.messages.map((message) => liveById.get(message.id) ?? message);
        const historyIds = new Set(fetched.messages.map((message) => message.id));
        for (const message of current.messages) {
          if (!historyIds.has(message.id)) merged.push(message);
        }
      }
      const stillTruncated = mode === 'prepend-chunk'
        ? fetched.transcriptWindow?.truncated === true && fetched.messages.length > 0
        : false;
      const totalCount = Math.max(
        merged.length,
        fetched.transcriptWindow?.totalCount ?? merged.length,
        current.transcriptWindow?.totalCount ?? merged.length,
      );
      nextConversation = {
        ...current,
        ...fetched,
        messages: merged,
        transcriptWindow: {
          truncated: stillTruncated,
          loadedCount: merged.length,
          totalCount: stillTruncated ? totalCount : merged.length,
          source: fetched.transcriptWindow?.source ?? 'durable-log',
        },
      };
      detailedConversationRef.current = nextConversation;
      return nextConversation;
    });
    return nextConversation;
  }, []);

  const loadEarlierTranscriptChunk = useCallback(async () => {
    const id = currentConversationIdRef.current;
    const snapshot = detailedConversationRef.current;
    if (!id || !snapshot || snapshot.id !== id) return;
    if (snapshot.transcriptWindow?.truncated !== true) return;
    if (transcriptFetchInFlightRef.current?.conversationId === id) return;

    const beforeMessageId = snapshot.messages[0]?.id;
    const token = Symbol('earlier-chunk');
    setIsLoadingFullTranscript(true);
    const run = (async (): Promise<Conversation | null> => {
      try {
        const fetched = await chatService.getConversation(
          id,
          beforeMessageId
            ? { messageLimit: CHAT_HYDRATION_MESSAGE_LIMIT, beforeMessageId }
            : {},
        );
        if (currentConversationIdRef.current !== id) return null;
        return mergeFetchedTranscript(id, fetched, beforeMessageId ? 'prepend-chunk' : 'full');
      } catch (err) {
        log.error('Failed to load earlier transcript chunk', { conversationId: id, err });
        return null;
      } finally {
        if (transcriptFetchInFlightRef.current?.token === token) {
          transcriptFetchInFlightRef.current = null;
        }
        if (currentConversationIdRef.current === id) {
          setIsLoadingFullTranscript(false);
        }
      }
    })();
    transcriptFetchInFlightRef.current = {
      conversationId: id,
      full: !beforeMessageId,
      token,
      promise: run,
    };
    await run;
  }, [mergeFetchedTranscript]);

  const ensureFullTranscriptLoaded = useCallback(async (): Promise<Conversation | null> => {
    const id = currentConversationIdRef.current;
    const snapshot = detailedConversationRef.current;
    if (!id || !snapshot || snapshot.id !== id) return null;
    if (snapshot.transcriptWindow?.truncated !== true) return snapshot;

    const existing = transcriptFetchInFlightRef.current;
    if (existing?.conversationId === id) {
      if (existing.full) return existing.promise;
      await existing.promise;
      const afterChunk = detailedConversationRef.current;
      if (!afterChunk || afterChunk.id !== id || afterChunk.transcriptWindow?.truncated !== true) {
        return afterChunk?.id === id ? afterChunk : null;
      }
    }

    const token = Symbol('full-transcript');
    setIsLoadingFullTranscript(true);
    const run = (async (): Promise<Conversation | null> => {
      try {
        const fetched = await chatService.getConversation(id);
        if (currentConversationIdRef.current !== id) return null;
        return mergeFetchedTranscript(id, fetched, 'full');
      } catch (err) {
        log.error('Failed to load full transcript', { conversationId: id, err });
        if (currentConversationIdRef.current === id) {
          setError(t('chat.page.detailsLoadFailed', { id }));
        }
        return null;
      } finally {
        if (transcriptFetchInFlightRef.current?.token === token) {
          transcriptFetchInFlightRef.current = null;
        }
        if (currentConversationIdRef.current === id) {
          setIsLoadingFullTranscript(false);
        }
      }
    })();
    transcriptFetchInFlightRef.current = { conversationId: id, full: true, token, promise: run };
    return run;
  }, [mergeFetchedTranscript, t]);

  // Switching conversations: drop any approval prompt belonging to the previous
  // one so it can't linger on the newly-viewed conversation. The correct prompt
  // re-appears from the (replayed) event stream if the now-viewed conversation
  // is itself awaiting approval.
  useKeyChange(currentConversationId, () => {
    setPendingToolCalls(null);
    setPendingQuestion(null);
    setPendingElicitation(null);
    setNodeOverride(null);
    setEditingMessage(null);
    setIsEditingTitle(false);
    setPendingFlowSwitch(null);
    if (preservedSwitchError && preservedSwitchError.targetConversationId === currentConversationId) {
      setError(preservedSwitchError.message);
      setErrorInfo(null);
      setPreservedSwitchError(null);
    } else {
      setError(null);
      setErrorInfo(null);
      if (preservedSwitchError) {
        setPreservedSwitchError(null);
      }
    }
    setLiveStats(null);
    setLiveActivity(EMPTY_LIVE_ACTIVITY);
    setLiveLanes(EMPTY_LIVE_LANES);
    setCurrentTodos([]);
    setSdkStatus(null);
    setSseVisitedNodeIds(new Set());
    setDebuggerEvents([]);
    setRetryWait((prev) => (prev && prev.conversationId === currentConversationId ? prev : null));
    if (loadingConversationId !== currentConversationId) {
      setIsLoading(false);
      setLoadingConversationId(null);
    }
    if (!currentConversationId) {
      // Clear details if no conversation is selected
      setDetailedConversation(null);
      setIsLoadingDetails(false);
      setDetailsError(null);
    }
  });
  useEffect(() => {
    pendingInputSnapshotGenerationRef.current++;
    pendingInputPositionRef.current = { conversationId: currentConversationId, seq: -1 };
    if (currentConversationId) fetchDetailedConversation(currentConversationId);
  }, [currentConversationId, fetchDetailedConversation]); // Trigger fetch when selection changes

  // Treat the first message snapshot for a conversation as passive hydration.
  // Only result ids appended after that baseline are eligible for the default
  // auto-open policy, so revisiting/reloading history cannot resurrect Apps.
  useEffect(() => {
    const conversationId = detailedConversation?.id;
    if (!conversationId || conversationId !== currentConversationId) return;

    const fresh = observeNewMcpAppResultIds(
      observedMcpAppResultIdsRef.current,
      conversationId,
      detailedConversation.messages,
    );
    if (fresh.length === 0) return;
    setAutoOpenMcpAppResultIds(new Set(latestMcpAppResultIdsByResource(
      detailedConversation.messages,
      fresh,
    )));
  }, [currentConversationId, detailedConversation?.id, detailedConversation?.messages]);

  // The child latches the positive auto-launch command. Retire transient ids so
  // a later render-window remount cannot replay the same historical launch.
  useTimeout(
    () => setAutoOpenMcpAppResultIds(NO_KEYS),
    autoOpenMcpAppResultIds.size === 0 ? null : 1_500,
    autoOpenMcpAppResultIds,
  );

  const recoveryParentSummary = detailedConversation?.parentConversationId
    ? conversationList.find((conversation) => conversation.id === detailedConversation.parentConversationId)
    : undefined;

  useEffect(() => {
    const conversationId = detailedConversation?.id;
    const shouldLoad = Boolean(
      conversationId &&
      detailedConversation?.status === 'error',
    );
    if (!shouldLoad || !conversationId) return;
    let disposed = false;
    const controller = new AbortController();
    void chatService.getSubflowRecoveryOptions(conversationId, controller.signal)
      .then((options) => {
        if (!disposed) setSubflowRecoveryOptions(options.hasRecoverableFamily ? options : null);
      })
      .catch((err) => {
        log.warn('Could not load subflow recovery options', { conversationId, err });
        if (!disposed) setSubflowRecoveryOptions(null);
      });
    return () => { disposed = true; controller.abort(); };
  }, [
    detailedConversation?.id,
    detailedConversation?.parentConversationId,
    detailedConversation?.status,
    recoveryParentSummary?.status,
    recoveryParentSummary?.updatedAt,
    recoveryParentSummary?.recovery?.updatedAt,
  ]);

  // Reflect the viewed conversation's persisted "Require Tool Approval" setting in
  // the checkbox. Keyed on the conversation id so it only re-syncs on a switch, not
  // on every content refresh (which would clobber a just-toggled value mid-run).
  useKeyChange(detailedConversation?.id, () => {
    if (detailedConversation) setRequireApproval(detailedConversation.requireApproval ?? false);
  });
  useEffect(() => {
    if (detailedConversation) {
      savedApprovalRef.current = { conversationId: detailedConversation.id, value: detailedConversation.requireApproval === true };
    }
  }, [detailedConversation?.id]);

  // Toggle handler: update the checkbox and immediately persist the setting on the
  // conversation. Saves run one after another, so a later batch always sees the
  // newest saved choice. A brand-new, not-yet-persisted conversation may 404 —
  // harmless, since the value is also sent with the next run and saved then. Any
  // other failure puts the checkbox back to the saved value and says so (#1284),
  // unless the person has moved on to another conversation or a newer choice.
  const handleRequireApprovalChange = useCallback(async (value: boolean) => {
    setRequireApproval(value);
    if (!currentConversationId) return;
    const conversationId = currentConversationId;
    const attempt = ++approvalSaveAttemptRef.current;
    const save = approvalSaveChainRef.current.then(() => chatService.updateConversationApproval(conversationId, value));
    approvalSaveChainRef.current = save.then(() => undefined, () => undefined);
    try {
      await save;
      savedApprovalRef.current = { conversationId, value };
    } catch (err) {
      if (err instanceof ChatApiError && err.status === 404) return;
      log.warn('Failed to persist requireApproval setting', { conversationId, err });
      if (attempt !== approvalSaveAttemptRef.current || currentConversationIdRef.current !== conversationId) return;
      const saved = savedApprovalRef.current;
      setRequireApproval(saved.conversationId === conversationId ? saved.value : !value);
      // The line shows the details of `errorInfo` when there are any, so drop an
      // older run error (for example a Stop) or this message would stay hidden.
      setErrorInfo(null);
      setError(t('chat.page.approvalSaveFailed'));
    }
  }, [currentConversationId, t]);

  // --- Conversation Management Functions ---

  // Get current conversation summary from the list for UI elements
  const currentConversationSummary = conversationList.find(
    (conv) => conv.id === currentConversationId
  ) || null;
  // Details of the chat on screen, never those of the one shown before it.
  const viewedConversation = detailedConversation?.id === currentConversationId ? detailedConversation : null;
  const isDebugPaused =
    !debugDetaching
    && (
      activeDebuggerSession.isDebugPaused
      || (
        !!currentConversationId
        && !runningConvs.has(currentConversationId)
        && (
          currentConversationSummary?.status === 'paused_debug'
          || viewedConversation?.status === 'paused_debug'
        )
      )
    );
  const viewedFlowId = currentConversationSummary?.flowId || viewedConversation?.flowId || null;
  const viewedPersonaId = currentConversationSummary?.personaId || viewedConversation?.personaId || null;
  const viewingQuickChat = Boolean(currentConversationId) && isQuickChatFlowId(viewedFlowId);
  const quickChatRunning = viewingQuickChat && runningConvs.has(currentConversationId!);
  const quickChatAllowed = settings?.modelAccess?.quickChat !== false;
  // The chat cannot be used at all: an archived Persona, details still loading,
  // or no agent or Persona to talk to.
  const conversationUnavailable = Boolean(
    detailedConversation?.personaArchived
    || currentConversationSummary?.personaArchived
  ) || isLoadingDetails || !(
    detailedConversation?.personaId
    || currentConversationSummary?.personaId
    || detailedConversation?.flowId
    || currentConversationSummary?.flowId
  );

  // flowId → flow name map for the sidebar, so each conversation can show which
  // flow it used (issue #147). Memoized off the loaded flows list; quick-chat
  // pseudo-flows are labelled from their id inside ChatHistory.
  const flowNames = useMemo(() => {
    const map: Record<string, string> = {};
    for (const f of flows) {
      if (f.id) map[f.id] = f.name;
    }
    return map;
  }, [flows]);
  const [personaNames, setPersonaNames] = useState<Record<string, string>>({});

  // Nodes of the conversation's flow, for message attribution + the edit
  // dropdown. Memoized: a fresh array per render would defeat the memoized
  // message bubbles (prop identity would change on every SSE event).
  // The conversation's full flow definition — pre-rendered by the visual node
  // picker (FlowNodePicker) so the user picks a node from the graph, not a flat
  // list. Referentially stable while the flow doesn't change (safe to hand to
  // memoized children).
  const currentFlow = useMemo(
    () => detailedConversation?.personaId
      ? null
      : flows.find(f => f.id === detailedConversation?.flowId) || null,
    [flows, detailedConversation?.flowId, detailedConversation?.personaId]
  );

  const handleAskFlujoAction = useCallback((action: AskFlujoUiAction) => {
    if (action.target.kind === 'chat-message' && action.target.id && action.type === 'highlight') {
      const target = [...document.querySelectorAll('[data-ask-flujo-message-id]')]
        .find(element => element.getAttribute('data-ask-flujo-message-id') === action.target.id) ?? null;
      const highlighted = highlightAskFlujoElement(target);
      return { success: highlighted, message: highlighted ? 'Highlighted the conversation message.' : 'That message is not currently visible.' };
    }
    if (action.target.kind === 'chat-field' && action.target.field === 'title') {
      if (action.type === 'highlight') {
        const highlighted = highlightAskFlujoElement(document.querySelector('[data-ask-flujo-chat-title]'));
        return { success: highlighted, message: highlighted ? 'Highlighted the conversation title.' : 'The title is not currently visible.' };
      }
      if (typeof action.value !== 'string' || !action.value.trim()) {
        return { success: false, message: 'The conversation title must be non-empty text.' };
      }
      setTitleDraft(action.value);
      setIsEditingTitle(true);
      return { success: true, message: 'Updated the title field. Confirm it with the normal save control.' };
    }
    return { success: false, message: 'That conversation UI target is not supported.' };
  }, []);

  useAskFlujoPage({
    scopeId: detailedConversation ? `chat:${detailedConversation.id}` : 'chat:none',
    pageType: 'chat',
    route: '/chat',
    title: detailedConversation?.title ?? t('nav.talk'),
    identifiers: {
      conversationId: detailedConversation?.id ?? currentConversationId,
      flowId: detailedConversation?.flowId ?? null,
      personaId: detailedConversation?.personaId ?? null,
    },
    data: {
      conversation: detailedConversation,
      selectedFlow: currentFlow,
      requireApproval,
      executeInDebugger,
    },
    capabilities: {
      highlightTargets: [
        ...(detailedConversation?.messages ?? []).map(message => ({
          kind: 'chat-message',
          id: message.id,
          role: message.role,
          processNodeId: message.processNodeId,
        })),
        { kind: 'chat-field', field: 'title' },
      ],
      editableTargets: [{ kind: 'chat-field', field: 'title' }],
      notes: ['The conversation id and selected Flow or Persona are supplied explicitly.'],
    },
  }, handleAskFlujoAction, 100);

  const availableNodes = useMemo(
    () =>
      currentFlow?.nodes?.map(node => ({
        id: node.id,
        label: node.data.label || node.id,
      })) || [],
    [currentFlow]
  );

  // Node ids actually executed in this conversation, for the Executed-Steps
  // panel (issue #213). Union of three graceful-fallback sources so the path is
  // recoverable whether or not the run's SharedState is currently hydrated:
  //  1. per-message processNodeId (append-style log, always on old convos),
  //  2. the nodeExecutionTracker (populated in debug + normal runs),
  //  3. the executionTrace (debug mode only).
  // Only visited nodes are added, so an untaken branch (B xor C) stays dimmed.
  const executedNodeIds = useMemo(() => deriveExecutedNodeIds({
    messages: detailedConversation?.messages,
    nodeExecutionTracker: debugState?.trackingInfo?.nodeExecutionTracker,
    executionTrace: debugState?.executionTrace,
    sseVisitedIds: sseVisitedNodeIds,
  }), [detailedConversation?.messages, debugState, sseVisitedNodeIds]);

  // Reset the SSE-accumulated visited set when the viewed conversation changes
  // so a previous conversation's executed nodes never bleed into another
  // (issue #243). Same-conversation refetches keep the same id and don't clear.
  useKeyChange(detailedConversation?.id, () => {
    setSseVisitedNodeIds(new Set());
    setDebuggerEvents([]);
  });

  // The node the NEXT message will be processed on, for the chat input's node
  // pill: a manual pick wins, then the server's currentNodeId, then the most
  // recent assistant message's node, then the flow's start node. Ids that don't
  // exist in the current flow (e.g. left over from a flow switch) are skipped.
  const currentNodeId = useMemo(() => {
    const isValid = (id?: string | null): id is string =>
      !!id && availableNodes.some(n => n.id === id);
    if (isValid(nodeOverride)) return nodeOverride;
    if (isValid(detailedConversation?.currentNodeId)) return detailedConversation!.currentNodeId!;
    const msgs = detailedConversation?.messages ?? [];
    for (let i = msgs.length - 1; i >= 0; i--) {
      const msg = msgs[i];
      if (msg.role === 'assistant' && isValid(msg.processNodeId)) return msg.processNodeId!;
    }
    return availableNodes[0]?.id ?? null;
  }, [nodeOverride, detailedConversation, availableNodes]);

  const adoptCreatedConversation = (created: ConversationListItem) => {
    setConversationList(prevList =>
      [created, ...prevList]
        .sort((a, b) => (b.lastUserMessageAt ?? b.updatedAt) - (a.lastUserMessageAt ?? a.updatedAt))
    );
    setCurrentConversationId(created.id);
    setDetailedConversation({
      id: created.id,
      title: created.title,
      flowId: created.flowId,
      ...(created.personaId ? { personaId: created.personaId } : {}),
      ...(created.personaBehaviorSlotKey
        ? { personaBehaviorSlotKey: created.personaBehaviorSlotKey }
        : {}),
      ...(created.activityId ? { activityId: created.activityId } : {}),
      ...(created.behaviorRevisionId ? { behaviorRevisionId: created.behaviorRevisionId } : {}),
      createdAt: created.createdAt,
      updatedAt: created.updatedAt,
      messages: [],
    });
    setIsLoadingDetails(false);
    setDetailsError(null);
  };

  // Create a new Flow conversation (legacy/default behavior).
  const createNewConversation = async (explicitFlowId?: string) => {
    log.debug('Attempting to create new conversation');
    setError(null); // Clear previous errors
    setErrorInfo(null); // Issue #383: keep errorInfo in sync with error

    // Determine the flowId - backend requires a non-null string.
    // An explicit flow (the "Start conversation" deep link from the Flow
    // Dashboard / FlowBuilder header, issue #148) wins when it points at a real
    // flow; otherwise prefer the last MANUALLY picked flow if it still exists
    // (issue #134, item 6), then the first favorited flow (#120), then the first
    // flow. `explicitFlowId` is guarded with typeof because this handler is also
    // wired directly to a button onClick, which would otherwise pass a MouseEvent.
    const explicitFlow =
      typeof explicitFlowId === 'string' && !isQuickChatFlowId(explicitFlowId)
        ? flows.find(f => f.id === explicitFlowId)
        : undefined;
    const rememberedFlow =
      lastPickedFlowId && !isQuickChatFlowId(lastPickedFlowId)
        ? flows.find(f => f.id === lastPickedFlowId)
        : undefined;
    const selectedFlowId = (explicitFlow ?? rememberedFlow ?? flows.find(f => f.favorite) ?? flows[0])?.id || null;
    if (!selectedFlowId) {
      // With no saved Flows, reveal the empty-state target chooser instead of
      // disabling New Chat: an active Persona can still start a conversation.
      log.debug('No Flow target available; showing the Flow/Persona chooser.');
      setCurrentConversationId(null);
      setDetailedConversation(null);
      return;
    }

    const newId = uuidv4();
    const now = Date.now();
    const initialTitle = t('chat.page.newTitle');

    // Prepare payload for the backend POST request
    const payload = {
      id: newId,
      title: initialTitle,
      flowId: selectedFlowId, // Use the determined flowId
      createdAt: now,
      updatedAt: now,
    };

    try {
      log.info('Sending request to create conversation on backend', { payload: JSON.stringify(payload) });
      // Make the POST request to the backend endpoint
      const createdConversationSummary = await chatService.createConversation(payload);
      log.info('Successfully created conversation on backend', { conversationId: createdConversationSummary.id });

      adoptCreatedConversation(createdConversationSummary);
      setIsLoadingDetails(false); // Ensure loading is off for the new view
      setDetailsError(null); // Clear any previous errors
      emitBigTutorialEvent({ type: 'conversation-created', conversationId: createdConversationSummary.id });

    } catch (err) {
      log.error('Error creating conversation on backend:', err);
      let errorMsg = t('chat.page.createFailed');
      if (err instanceof ChatApiError) {
        errorMsg += ` (${chatApiErrorMessage(err)})`;
      } else if (err instanceof Error) {
        errorMsg += ` (${err.message})`;
      }
      setError(errorMsg);
      // Do not update UI state if backend creation failed
    }
  };

  // A Persona draft has no Flow authority. The separate target marker is
  // replaced by the dispatcher with the full attribution triple on first run.
  const createPersonaConversation = async (personaId: string, behaviorSlotKey: string) => {
    // The ref closes the same-render gap that state-based loading flags leave
    // open when a selection is double-clicked before React re-renders.
    if (personaCreationPendingRef.current) return;
    personaCreationPendingRef.current = true;
    setError(null);
    setErrorInfo(null);
    const now = Date.now();
    const payload = {
      id: uuidv4(),
      title: t('chat.page.newTitle'),
      flowId: null,
      personaTargetId: personaId,
      personaBehaviorSlotKey: behaviorSlotKey,
      createdAt: now,
      updatedAt: now,
    };
    try {
      const created = await chatService.createConversation(payload);
      // ChatInput is intentionally unkeyed and remains mounted here, so its
      // local unsent text and attachments survive adoption of the new target.
      adoptCreatedConversation(created);
    } catch (err) {
      log.error('Error creating Persona conversation on backend:', err);
      const detail = err instanceof ChatApiError ? chatApiErrorMessage(err) : err instanceof Error ? err.message : '';
      setError(`${t('chat.page.createFailed')}${detail ? ` (${detail})` : ''}`);
    } finally {
      personaCreationPendingRef.current = false;
    }
  };

  // Deep link: ?flow=<id> starts a NEW conversation bound to that flow (issue
  // #148 — the "Start conversation" buttons on the Flow Dashboard and the
  // FlowBuilder header route here). Fires once flows have loaded so we only bind
  // to a flow that actually exists; an unknown or quick-chat id is ignored. The
  // param is cleared afterward so a refresh doesn't spawn another conversation.
  useEntityDeepLink({
    param: 'flow',
    ready: flows.length > 0,
    exists: (id) => flows.some(f => f.id === id) && !isQuickChatFlowId(id),
    onResolve: (id) => createNewConversation(id),
    consume: true,
    replacePath: '/chat',
  });

  // --- Quick actions "New Chat" (issue #396) --------------------------------
  // The bottom-left quick-actions menu lives in Navigation, but the standard
  // creation flow lives here, so the menu only expresses an INTENT and this
  // component performs it through the very same `createNewConversation`
  // (flow-selection priority, list/current/detail updates, error handling).
  // Two transports, one meaning:
  //   * `/chat?new=<token>` when the menu is used from another route (this page
  //     mounts and consumes the param, which is then stripped from the URL);
  //   * a window event when the menu is used while `/chat` is already on screen
  //     (pushing the same route would not re-run any deep link).
  // `consumeQuickActionToken` claims the token, so a request that somehow
  // arrives twice (Strict Mode, Back/Forward replay, both transports) still
  // creates exactly one conversation.
  const startQuickActionConversation = useStableCallback(() => {
    void createNewConversation();
  });

  useEntityDeepLink({
    param: NEW_CHAT_PARAM,
    ready: flows.length > 0,
    exists: (token) => isQuickActionTokenPending(token),
    onResolve: (token) => {
      if (consumeQuickActionToken(token)) startQuickActionConversation();
    },
    consume: true,
    replacePath: '/chat',
  });

  useEffect(() => subscribeNewChatRequests((token) => {
    if (consumeQuickActionToken(token)) startQuickActionConversation();
  }), [startQuickActionConversation]);

  // --- URL-originated sidebar reveal (issue #397) ---------------------------
  // A chat opened through a URL must not only be selected, it must be made
  // VISIBLE in the sidebar: materialized across pagination, un-collapsed and
  // scrolled into view. That intent is carried by a one-shot request object
  // rather than by `currentConversationId`, so ordinary clicks, list refreshes
  // and streamed updates keep their current (silent) behavior.
  const [sidebarRevealRequest, setSidebarRevealRequest] = useState<ChatRevealRequest | null>(null);
  const sidebarRevealKeyRef = useRef(0);
  const requestSidebarReveal = useCallback((id: string) => {
    sidebarRevealKeyRef.current += 1;
    setSidebarRevealRequest({ id, requestKey: sidebarRevealKeyRef.current });
  }, []);

  // Latest id the URL asked for, plus an in-flight guard, so a slow
  // "load every page" response can never select/reveal a stale conversation
  // after the user has navigated on.
  const deepLinkConversationIdRef = useRef<string | null>(null);
  const deepLinkMaterializingRef = useRef(false);
  const resolveConversationDeepLink = useCallback((id: string) => {
    deepLinkConversationIdRef.current = id;

    // Already on a loaded page → select + reveal immediately.
    if (conversationList.some((c) => c.id === id)) {
      setCurrentConversationId(id);
      requestSidebarReveal(id);
      return;
    }

    // Outside the loaded window: materialize every page through the existing
    // bulk loader (it filters pending deletes, merges local-only rows, sorts
    // and updates pagination) and only then decide.
    if (!conversationPaginationRef.current.hasMore || deepLinkMaterializingRef.current) {
      log.warn('Conversation deep link target does not exist, ignoring', { id });
      return;
    }
    deepLinkMaterializingRef.current = true;
    void loadAllConversations()
      .then((merged) => {
        if (deepLinkConversationIdRef.current !== id) return; // superseded by a newer URL
        if (!merged.some((c) => c.id === id)) {
          log.warn('Conversation deep link target does not exist, ignoring', { id });
          return;
        }
        setCurrentConversationId(id);
        requestSidebarReveal(id);
      })
      .catch((error) => {
        log.warn('Could not materialize conversation deep link target', { id, error });
      })
      .finally(() => {
        deepLinkMaterializingRef.current = false;
      });
  }, [conversationList, loadAllConversations, requestSidebarReveal, setCurrentConversationId]);

  // Deep link: `?conversation=<id>` selects an existing conversation (issue
  // #374 — `magicLink.ts` has built this link since Phase 1, but nothing
  // consumed it). Durable (not consumed): kept in the URL so refresh/Back
  // keep pointing at the same conversation, mirroring the `?flow=<id>&mode=edit`
  // pattern in `/flows`. Fires once the conversation list has loaded so an
  // unknown id is reliably rejected rather than raced.
  useEntityDeepLink({
    param: 'conversation',
    ready: !isLoadingHistory,
    // The sidebar is paginated, so "not on the loaded page" is NOT the same as
    // "does not exist" (#397). Accept the id when more pages exist and let
    // `resolveConversationDeepLink` materialize + verify it before selecting.
    exists: (id) =>
      conversationList.some((c) => c.id === id) || conversationPaginationRef.current.hasMore,
    onResolve: (id) => resolveConversationDeepLink(id),
  });

  // #374: `?message=<id>` (optionally alongside `?conversation=<id>`) scrolls
  // to and briefly highlights a specific message once the selected
  // conversation's messages have loaded. When initial hydration only fetched
  // a recent suffix and the linked message is older, hydrate the full
  // conversation transparently before resolving the link.
  const [anchorMessageId, setAnchorMessageId] = useState<string | null>(null);
  const pendingDeepLinkMessageId = typeof window !== 'undefined'
    ? new URLSearchParams(window.location.search).get('message')
    : null;
  const deepLinkNeedsFullHistory = Boolean(
    !isLoadingDetails
    && detailedConversation
    && detailedConversation.id === currentConversationId
    && pendingDeepLinkMessageId
    && detailedConversation.transcriptWindow?.truncated === true
    && !detailedConversation.messages.some((m) => m.id === pendingDeepLinkMessageId),
  );
  useEffect(() => {
    if (deepLinkNeedsFullHistory) {
      void ensureFullTranscriptLoaded();
    }
  }, [deepLinkNeedsFullHistory, ensureFullTranscriptLoaded]);

  useEntityDeepLink({
    param: 'message',
    ready:
      !isLoadingDetails
      && !!detailedConversation
      && detailedConversation.id === currentConversationId
      && !deepLinkNeedsFullHistory,
    exists: (id) => !!detailedConversation?.messages?.some((m) => m.id === id),
    onResolve: (id) => setAnchorMessageId(id),
    consume: true,
    // Drop only `?message=`; keep the conversation magic link in the URL (#398)
    // so the navbar link survives a message deep link.
    replacePath: currentConversationId
      ? magicLinkPath({ kind: 'conversation', id: currentConversationId })
      : '/chat',
  });

  // --- Full-conversation in-chat search (issue #1861) ---
  const [transcriptSearchOpen, setTranscriptSearchOpen] = useKeyedState<boolean>(
    currentConversationId,
    false,
  );
  const [transcriptSearchFocusKey, setTranscriptSearchFocusKey] = useState(0);
  const [transcriptSearchQuery, setTranscriptSearchQuery] = useKeyedState<string>(
    currentConversationId,
    '',
  );
  const debouncedTranscriptSearchQuery = useDebouncedValue(transcriptSearchQuery, 120);
  const [selectedSearchBubbleId, setSelectedSearchBubbleId] = useKeyedState<string | null>(
    currentConversationId,
    null,
  );
  const [searchJumpRequestKey, setSearchJumpRequestKey] = useState(0);

  const openTranscriptSearch = useCallback(() => {
    setTranscriptSearchOpen(true);
    setTranscriptSearchFocusKey((key) => key + 1);
  }, [setTranscriptSearchOpen]);

  const closeTranscriptSearch = useCallback(() => {
    setTranscriptSearchOpen(false);
    setTranscriptSearchQuery('');
    setSelectedSearchBubbleId(null);
  }, [setSelectedSearchBubbleId, setTranscriptSearchOpen, setTranscriptSearchQuery]);

  // Transparently hydrate any unhydrated earlier messages as soon as the user
  // searches within the conversation so matches across the entire thread are found.
  useEffect(() => {
    if (
      transcriptSearchOpen
      && transcriptSearchQuery.trim().length > 0
      && detailedConversation?.id === currentConversationId
      && detailedConversation?.transcriptWindow?.truncated === true
    ) {
      void ensureFullTranscriptLoaded();
    }
  }, [
    currentConversationId,
    detailedConversation?.id,
    detailedConversation?.transcriptWindow?.truncated,
    ensureFullTranscriptLoaded,
    transcriptSearchOpen,
    transcriptSearchQuery,
  ]);

  // Ctrl+F / Cmd+F opens in-chat search when a conversation transcript is active.
  useEffect(() => {
    if (!currentConversationId || typeof window === 'undefined') return undefined;
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey && event.key.toLowerCase() === 'f') {
        if (document.querySelector('[role="dialog"]')) return;
        event.preventDefault();
        openTranscriptSearch();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [currentConversationId, openTranscriptSearch]);

  const searchableBubbles = useMemo(
    () => (
      transcriptSearchOpen && detailedConversation?.id === currentConversationId
        ? buildSearchableBubbles(detailedConversation.messages)
        : []
    ),
    [currentConversationId, detailedConversation, transcriptSearchOpen],
  );
  const transcriptSearchMatches = useMemo(
    () => (
      transcriptSearchOpen
        ? findConversationSearchMatches(searchableBubbles, transcriptSearchQuery)
        : []
    ),
    [searchableBubbles, transcriptSearchOpen, transcriptSearchQuery],
  );
  const debouncedSearchMatches = useMemo(
    () => (
      transcriptSearchOpen
        ? findConversationSearchMatches(searchableBubbles, debouncedTranscriptSearchQuery)
        : []
    ),
    [debouncedTranscriptSearchQuery, searchableBubbles, transcriptSearchOpen],
  );

  const activeSearchMatchIndex = useMemo(() => {
    if (transcriptSearchMatches.length === 0) return -1;
    if (selectedSearchBubbleId) {
      const idx = transcriptSearchMatches.findIndex((m) => m.bubbleId === selectedSearchBubbleId);
      if (idx >= 0) return idx;
    }
    return 0;
  }, [selectedSearchBubbleId, transcriptSearchMatches]);

  const activeSearchJumpBubbleId = useMemo(() => {
    if (!transcriptSearchOpen) return null;
    if (selectedSearchBubbleId && transcriptSearchMatches.some((m) => m.bubbleId === selectedSearchBubbleId)) {
      return selectedSearchBubbleId;
    }
    return debouncedSearchMatches[0]?.bubbleId ?? null;
  }, [debouncedSearchMatches, selectedSearchBubbleId, transcriptSearchMatches, transcriptSearchOpen]);

  const handleNextSearchMatch = useCallback(() => {
    if (transcriptSearchMatches.length === 0) return;
    const nextIndex = activeSearchMatchIndex < 0
      ? 0
      : (activeSearchMatchIndex + 1) % transcriptSearchMatches.length;
    setSelectedSearchBubbleId(transcriptSearchMatches[nextIndex].bubbleId);
    setSearchJumpRequestKey((key) => key + 1);
  }, [activeSearchMatchIndex, setSelectedSearchBubbleId, transcriptSearchMatches]);

  const handlePreviousSearchMatch = useCallback(() => {
    if (transcriptSearchMatches.length === 0) return;
    const prevIndex = activeSearchMatchIndex <= 0
      ? transcriptSearchMatches.length - 1
      : activeSearchMatchIndex - 1;
    setSelectedSearchBubbleId(transcriptSearchMatches[prevIndex].bubbleId);
    setSearchJumpRequestKey((key) => key + 1);
  }, [activeSearchMatchIndex, setSelectedSearchBubbleId, transcriptSearchMatches]);

  const effectiveAnchorMessageId = activeSearchJumpBubbleId ?? anchorMessageId;
  useLayoutEffect(() => {
    if (effectiveAnchorMessageId) {
      chatScrollNav.unpinFromBottom();
    }
  }, [chatScrollNav, effectiveAnchorMessageId, searchJumpRequestKey]);

  /**
   * #398: keep the canonical conversation magic link in the address bar so the
   * navbar (and the browser itself) always exposes a shareable URL for whatever
   * chat is on screen. Every selection path — sidebar click, newly created
   * conversation, post-delete fallback, deep link — funnels through
   * `currentConversationId`, so synchronizing here covers all of them without
   * sprinkling router calls over individual controls.
   *
   * Ordering matters: this effect is declared *after* the `?conversation=`
   * deep-link hook, so on the render where the history finishes loading the
   * inbound link has already selected its target (which updates
   * `currentConversationIdRef` synchronously) and we never overwrite an inbound
   * link with the previously persisted conversation. While the list is still
   * loading — or a paginated deep-link target is still being materialized — the
   * query stays untouched and remains the source of truth.
   *
   * `replace` (not `push`) so a session of sidebar clicks does not bury the
   * previous page under one history entry per conversation.
   */
  useEffect(() => {
    if (typeof window === 'undefined') return;
    if (isLoadingHistory || deepLinkMaterializingRef.current) return;

    const params = new URLSearchParams(window.location.search);

    // `?flow=`, `?message=` and `?new=` are one-shot links consumed by their
    // own hooks (which then rewrite the URL themselves, `?message=` back to the
    // canonical conversation link). Rewriting the query first would swallow
    // them — for `?new=` (#396) that would silently drop a New Chat request.
    if (params.get('flow') || params.get('message') || params.get(NEW_CHAT_PARAM)) return;

    const activeId = currentConversationIdRef.current;
    const paramId = params.get('conversation');

    if (activeId) {
      // Idempotent: re-resolving the id already in the query is a no-op, which
      // is what keeps this effect and the deep-link hook from ping-ponging.
      if (paramId !== activeId) {
        router.replace(magicLinkPath({ kind: 'conversation', id: activeId }));
      }
      return;
    }

    // No active conversation (cleared, deleted with nothing left, or an invalid
    // inbound id that was rejected): never leave a stale link behind.
    if (paramId) router.replace('/chat');
  }, [currentConversationId, conversationList, isLoadingHistory, router]);

  // Clear the highlight a couple of seconds after landing so it doesn't linger
  // forever, and reset it whenever the viewed conversation changes.
  useTimeout(() => setAnchorMessageId(null), anchorMessageId ? 4000 : null, anchorMessageId);
  useKeyChange(currentConversationId, () => setAnchorMessageId(null));

  // --- Quick Chat (issue #61): a model + optional MCP servers, no saved flow ---
  const [quickChatOpen, setQuickChatOpen] = useState<boolean>(false);

  // Synthesize the ephemeral flow, create a conversation seeded with it as a
  // snapshot, then select it. Every turn afterwards uses the normal streaming
  // send path (the engine resolves the flow from the snapshot on the state).
  const startQuickChat = async (selection: QuickChatStartSelection) => {
    setError(null);
    setErrorInfo(null); // Issue #383: keep errorInfo in sync with error
    const conversationId = uuidv4();
    // Throws on failure → surfaced by the dialog's own error state.
    const { flow } = await chatService.synthesizeQuickChat({
      conversationId,
      modelId: selection.modelId,
      servers: selection.servers,
      systemPrompt: selection.systemPrompt,
    });

    const now = Date.now();
    const created = await chatService.createConversation({
      id: conversationId,
      title: t('chat.page.quickChat'),
      flowId: flow.id,
      flowSnapshot: flow,
      createdAt: now,
      updatedAt: now,
    });

    setConversationList(prev =>
      [created, ...prev].sort((a, b) => (b.lastUserMessageAt ?? b.updatedAt) - (a.lastUserMessageAt ?? a.updatedAt))
    );
    setCurrentConversationId(created.id);
    setDetailedConversation({
      id: created.id,
      title: created.title,
      flowId: created.flowId,
      quickChatModelId: selection.modelId,
      createdAt: created.createdAt,
      updatedAt: created.updatedAt,
      messages: [],
    });
    setIsLoadingDetails(false);
    setDetailsError(null);
    setQuickChatOpen(false);
  };

  const saveQuickChatConfig = (conversationId: string, config: QuickChatConfig) => {
    setDetailedConversation((prev) => prev?.id === conversationId ? { ...prev, ...config } : prev);
  };
  const quickChatConfig = useQuickChatConfig({
    conversationId: currentConversationId,
    saved: {
      quickChatModelId: viewedConversation?.quickChatModelId,
      modelOverrides: viewedConversation?.modelOverrides,
    },
    isUnsaved: (conversationId) => localOnlyConversationIdsRef.current.has(conversationId),
    onSaved: saveQuickChatConfig,
    onFailed: (conversationId, err) => {
      log.error('Could not save the model settings of a Quick Chat', { conversationId, err });
      if (currentConversationIdRef.current !== conversationId) return;
      const detail = err instanceof ChatApiError ? chatApiErrorMessage(err) : err instanceof Error ? err.message : '';
      setErrorInfo(null);
      setError(`${t('chat.page.updateModelFailed')}${detail ? ` (${detail})` : ''}`);
    },
  });

  const handleTargetModelSelect = useStableCallback(async (modelId: string) => {
    if (viewingQuickChat) {
      if (quickChatConfig.config.quickChatModelId !== modelId) quickChatConfig.change({ quickChatModelId: modelId });
      return;
    }
    if (creatingQuickChatFromTargetRef.current) return;
    creatingQuickChatFromTargetRef.current = true;
    try {
      await startQuickChat({ modelId, servers: [] });
    } catch (err) {
      log.error('Failed to start Quick Chat from model target picker', { modelId, err });
      setError(err instanceof Error ? err.message : t('chat.quick.startFailed'));
    } finally {
      creatingQuickChatFromTargetRef.current = false;
    }
  });

  // Update conversation (primarily updates the detailed view now)
  // Used for local updates like adding user message, toggling disabled state
  const updateDetailedConversationState = useCallback((updatedDetailedConv: Conversation) => {
    log.debug('Updating detailed conversation state locally', { conversationId: updatedDetailedConv.id });
    const updatedWithTimestamp = {
      ...updatedDetailedConv,
      updatedAt: Date.now() // Ensure timestamp is updated
    };
    setDetailedConversation(updatedWithTimestamp);

    // Also update the summary in the list for immediate UI feedback (e.g., title change)
    setConversationList(prevList =>
      prevList.map(conv =>
        conv.id === updatedWithTimestamp.id
          ? { ...conv, title: updatedWithTimestamp.title, updatedAt: updatedWithTimestamp.updatedAt } // Update relevant summary fields
          : conv
      ).sort((a, b) => (b.lastUserMessageAt ?? b.updatedAt) - (a.lastUserMessageAt ?? a.updatedAt)) // Keep sorted
    );
  }, []);

  // --- Live execution event stream (SSE) ---
  // Tool progress commits at most every TOOL_PROGRESS_COMMIT_INTERVAL_MS; the newest event wins.
  const enqueueToolProgress = useBatchedCallback<Extract<ExecutionEvent, { type: 'tool:progress' }>>((events) => {
    const activeId = currentConversationIdRef.current;
    const matching = events.filter((candidate) => !candidate.conversationId || candidate.conversationId === activeId);
    const event = matching[matching.length - 1];
    if (!event) return;
    if (event.laneIndex != null) {
      setLiveLanes(prev => applyLaneEvent(prev, event));
    }
    setLiveStats(prev => ({
      totalTokens: prev?.totalTokens ?? 0,
      ...(prev?.tokensNotReported ? { tokensNotReported: true } : {}),
      activeNode: toolProgressStatus(event.name, event.message),
      startedAt: prev?.startedAt ?? Date.now(),
      lastEventAt: Date.now(),
    }));
  }, TOOL_PROGRESS_COMMIT_INTERVAL_MS);
  const flushToolProgress = enqueueToolProgress.flush;

  // Cap transcript reconciliation at 10 fps while preserving every byte of
  // the streamed response. The final/non-delta event flushes synchronously,
  // so this introduces no ordering gap at model or run completion.
  const enqueueModelDelta = useBatchedCallback<ModelDeltaEvent>((pending) => {
    const activeId = currentConversationIdRef.current;
    const matching = pending.filter((candidate) => !candidate.conversationId || candidate.conversationId === activeId);
    if (matching.length === 0) return;
    setDetailedConversation(prev => (prev && prev.id === activeId ? applyModelDeltaBatch(prev, matching) : prev));
    setLiveStats(prev => ({
      totalTokens: prev?.totalTokens ?? 0,
      ...(prev?.tokensNotReported ? { tokensNotReported: true } : {}),
      activeNode: prev?.activeNode ?? null,
      startedAt: prev?.startedAt ?? Date.now(),
      lastEventAt: Date.now(),
    }));
  }, MODEL_DELTA_COMMIT_INTERVAL_MS);
  const flushModelDeltas = enqueueModelDelta.flush;

  const closeEventStream = useCallback(() => {
    const closingConversationId = eventStreamConversationIdRef.current;
    eventStreamConversationIdRef.current = null;
    eventStreamGenerationRef.current++;
    setStreamRecovery(null);
    if (!closingConversationId || closingConversationId === currentConversationIdRef.current) {
      flushModelDeltas();
    } else {
      enqueueModelDelta.cancel();
    }
    enqueueToolProgress.cancel();
    liveToolOutput.clear();
    if (eventSourceRef.current) {
      log.debug('Closing execution event stream');
      eventSourceRef.current.close();
      eventSourceRef.current = null;
    }
  }, [enqueueModelDelta, enqueueToolProgress, flushModelDeltas]);

  // Take down the live view (indicator, stream, input gate) of a run that
  // ended, unless the view already follows another conversation's run.
  const releaseLiveView = useCallback((conversationId?: string): boolean => {
    const owner = loadingConversationIdRef.current;
    if (conversationId && owner && owner !== conversationId) return false;
    setLiveStats(null);
    setLiveActivity(EMPTY_LIVE_ACTIVITY);
    setLiveLanes(EMPTY_LIVE_LANES);
    setIsLoading(false);
    setLoadingConversationId(null);
    closeEventStream();
    return true;
  }, [closeEventStream]);

  // Patch one conversation's sidebar status in place. No re-sort: a status
  // change alone must not reshuffle the list; identity is kept when unchanged.
  const patchConversationStatus = useCallback(
    (conversationId: string, status: ConversationListItem['status']) => {
      setConversationList(prev => {
        const idx = prev.findIndex(c => c.id === conversationId);
        if (idx === -1 || prev[idx].status === status) return prev;
        const next = [...prev];
        next[idx] = { ...next[idx], status };
        return next;
      });
    },
    []
  );

  // Apply a single execution event from the SSE stream to local UI state.
  const chatWorkflows = useChatWorkflows(currentConversationId);
  const refreshWorkflows = chatWorkflows.refresh;
  const applyExecutionEvent = useCallback((event: ExecutionEvent, streamConversationId?: string) => {
    const eventConversationId = event.conversationId ?? streamConversationId ?? null;
    const isViewedConversation =
      eventConversationId !== null && eventConversationId === currentConversationIdRef.current;
    if (!isViewedConversation) {
      if (!eventConversationId) return;
      switch (event.type) {
        case 'run:start':
          patchConversationStatus(eventConversationId, 'running');
          markConversationStopped(eventConversationId, false);
          break;
        case 'run:awaiting_approval': {
          const open = unansweredToolCalls(event.pendingToolCalls || [], answeredToolCallIdsRef.current);
          patchConversationStatus(eventConversationId, open?.length ? 'awaiting_tool_approval' : 'running');
          break;
        }
        case 'breakpoint:hit':
        case 'run:paused':
          markConvRunning(eventConversationId, false);
          patchConversationStatus(eventConversationId, 'paused_debug');
          updateConversationDebugger(eventConversationId, {
            isDebugPaused: true,
            debugSessionActive: true,
            debugAttaching: false,
          });
          if (loadingConversationIdRef.current === eventConversationId) {
            releaseLiveView(eventConversationId);
          }
          break;
        case 'run:done':
          markConvRunning(eventConversationId, false);
          patchConversationStatus(eventConversationId, event.status);
          releaseLiveView(eventConversationId);
          fetchConversations(undefined, { silent: true });
          break;
        case 'recovery:transition': {
          const cancelled = event.recovery.classification === 'cancelled';
          if (cancelled) markConversationStopped(eventConversationId, true);
          setConversationList(prev => {
            const idx = prev.findIndex(c => c.id === eventConversationId);
            if (idx === -1) return prev;
            const next = [...prev];
            next[idx] = { ...next[idx], recovery: event.recovery };
            return next;
          });
          break;
        }
        default:
          break;
      }
      return;
    }

    // Ordered dedupe: ignore anything we've already applied (e.g. replayed on
    // reconnect). usage accumulation depends on this to avoid double counting.
    if (typeof event.seq === 'number') {
      if (event.seq <= lastSeqRef.current) return;
      lastSeqRef.current = event.seq;
    }
    lastEventAtRef.current = Date.now();
    serverConfirmedRunRef.current = eventConversationId;
    const inputControlEvent = event.type === 'run:awaiting_question' || event.type === 'run:question_resolved'
      || event.type === 'run:awaiting_elicitation' || event.type === 'run:elicitation_resolved'
      || event.type === 'run:elicitation_cancelled' || event.type === 'run:done';
    const inputPosition = pendingInputPositionRef.current;
    const ownsPendingInputUpdate = event.conversationId === currentConversationIdRef.current
      && (inputPosition.conversationId !== event.conversationId || event.seq > inputPosition.seq);
    if (inputControlEvent && ownsPendingInputUpdate) {
      pendingInputPositionRef.current = { conversationId: event.conversationId, seq: event.seq };
    }

    if (event.type === 'model:delta') {
      setSdkStatus(previous => previous?.conversationId === event.conversationId ? null : previous);
      enqueueModelDelta(event);
      return;
    }
    if (event.type === 'tool:progress') {
      // Progress is transient liveness information. Coalesce it independently
      // instead of flushing transcript deltas and rendering the full chat for
      // every notification from a noisy third-party server.
      liveToolOutput.record(event);
      enqueueToolProgress(event);
      setRetryWait(prev => (
        prev && (!event.conversationId || prev.conversationId === event.conversationId) ? null : prev
      ));
      return;
    }
    flushToolProgress();
    // Preserve event order when a final message/model:end/run:done overtakes a
    // scheduled delta paint in the same browser task.
    flushModelDeltas();

    // Keep only graph-routing/activity events: token deltas and messages would
    // rebuild the canvas frame model on every streamed chunk without adding any
    // graph information. A fresh top-level run starts a new debugger session.
    if (
      event.type === 'run:start'
      || event.type === 'run:done'
      || event.type === 'run:paused'
      || event.type === 'breakpoint:hit'
      || event.type === 'subflow:start'
      || event.type === 'subflow:done'
      || event.type === 'node:enter'
      || event.type === 'node:exit'
      || event.type === 'handoff'
      || event.type === 'resource:read'
      || event.type === 'resource:write'
      || event.type === 'error'
    ) {
      setDebuggerEvents(prev => {
        if (event.type === 'run:start') return [event];
        const next = [...prev, event];
        return next.length > 2_000 ? next.slice(next.length - 2_000) : next;
      });
    }

    // Issue #400: a pending session-limit wait is superseded by ANY later event
    // from the same conversation — further progress, a terminal run:done/error,
    // or a cancellation. Clearing it here keeps the countdown self-healing
    // without a second source of truth for "is the run still waiting?".
    if (event.type !== 'recovery:retry') {
      setRetryWait(prev =>
        prev && (!event.conversationId || prev.conversationId === event.conversationId) ? null : prev
      );
    }

    const touch = (patch: Partial<{ totalTokens: number; activeNode: string | null }>) =>
      setLiveStats(prev => ({
        totalTokens: patch.totalTokens ?? prev?.totalTokens ?? 0,
        ...(prev?.tokensNotReported ? { tokensNotReported: true } : {}),
        activeNode: patch.activeNode !== undefined ? patch.activeNode : (prev?.activeNode ?? null),
        startedAt: prev?.startedAt ?? Date.now(),
        lastEventAt: Date.now(),
      }));

    // Live node-activity map for canvas highlighting (Tier 3). Kept separate
    // from liveStats: liveStats is a text summary, this is per-node state.
    const touchActivity = (mutate: (draft: LiveActivity) => void) =>
      setLiveActivity(prev => {
        const now = Date.now();
        const draft: LiveActivity = {
          byNode: { ...prev.byNode },
          byResource: { ...prev.byResource },
          byResourceName: { ...prev.byResourceName },
          resourceVersion: prev.resourceVersion,
        };
        mutate(draft);
        return pruneLiveActivity(draft, now);
      });

    // Subflow job events (issue #157): fold into the per-child progress rows
    // instead of the single activeNode string — concurrent lanes overwriting
    // activeNode is what made the header flicker between lanes. The lane
    // reducer owns node/tool/subflow activity for these events; everything
    // else (message, usage, resource highlighting, error) still falls through
    // to the switch below. run:start/run:done never carry laneIndex (child run
    // boundaries are translated to subflow:* by the emit wrapper).
    if (event.laneIndex != null) {
      setLiveLanes(prev => applyLaneEvent(prev, event));
      switch (event.type) {
        case 'node:enter':
          // Keep the canvas highlight (per-node, lane-agnostic) — only the
          // activeNode label is lane-scoped now.
          if (event.node?.nodeId) {
            const nodeId = event.node.nodeId;
            touchActivity(draft => { draft.byNode[nodeId] = { kind: 'active', ts: Date.now() }; });
            setSseVisitedNodeIds(prev => prev.has(nodeId) ? prev : new Set(prev).add(nodeId));
          }
          touch({});
          return;
        case 'tool:call':
        case 'subflow:start':
        case 'handoff':
          touch({}); // refresh lastEventAt without overwriting activeNode
          return;
        default:
          break; // message/usage/resource/error/subflow:done → main switch
      }
    }

    switch (event.type) {
      case 'run:start':
        setSdkStatus(null);
        setLiveStats({ totalTokens: 0, activeNode: null, startedAt: Date.now(), lastEventAt: Date.now() });
        setLiveActivity(EMPTY_LIVE_ACTIVITY);
        setLiveLanes(EMPTY_LIVE_LANES);
        setCurrentTodos([]);
        if (event.conversationId) {
          patchConversationStatus(event.conversationId, 'running');
          markConversationStopped(event.conversationId, false); // a new run clears the prior Stop notice
        }
        break;
      case 'model:status': {
        if (event.depth || event.laneIndex !== undefined) break;
        setSdkStatus(modelStatusLine(event, t));
        touch({});
        break;
      }
      case 'model:dispatch': {
        touch({ activeNode: event.turn.node.nodeName || event.turn.node.nodeId });
        if (!modelTurnIdsRef.current.has(event.turn.id)) {
          modelTurnIdsRef.current.add(event.turn.id);
          const next = [...modelTurnsRef.current, event.turn].sort((a, b) => a.timestamp - b.timestamp);
          modelTurnsRef.current = next;
          setModelTurns(next);
          if (modelTurnFollowLiveRef.current) {
            setSelectedModelTurnId(event.turn.id);
            setSelectedPreviewNodeId(null);
            setModelTurnSnapshot(null);
            setModelTurnError(null);
            setUnseenModelTurnCount(0);
          } else {
            setUnseenModelTurnCount(count => count + 1);
          }
        }
        break;
      }
      case 'model:dispatch-result':
        touch({});
        modelTurnsRef.current = modelTurnsRef.current.map(turn =>
          turn.id === event.dispatchId ? { ...turn, outcome: event.outcome } : turn
        );
        setModelTurns(modelTurnsRef.current);
        setModelTurnSnapshot(prev => prev?.entry.id === event.dispatchId
          ? { ...prev, entry: { ...prev.entry, outcome: event.outcome } }
          : prev
        );
        for (const key of modelTurnDetailCacheRef.current.keys()) {
          if (key.endsWith(`:${event.dispatchId}`)) modelTurnDetailCacheRef.current.delete(key);
        }
        break;
      case 'model:end':
        touch({});
        if (event.discard && event.messageId) {
          setDetailedConversation(prev => {
            if (!prev || prev.id !== event.conversationId) return prev;
            const messages = prev.messages.filter(message => message.id !== event.messageId);
            return messages.length === prev.messages.length ? prev : { ...prev, messages };
          });
        }
        break;
      case 'message': {
        const incoming = event.message as ChatMessage;
        touch({});
        setDetailedConversation(prev => {
          if (!prev || prev.id !== event.conversationId) return prev;
          const idx = prev.messages.findIndex(m => m.id === incoming.id);
          let messages: ChatMessage[];
          if (idx >= 0) {
            messages = [...prev.messages];
            // Spread across role-union members widens the type; the merged
            // object is a valid ChatMessage, so assert it.
            messages[idx] = { ...messages[idx], ...incoming } as ChatMessage;
          } else {
            messages = [...prev.messages, incoming];
          }
          return { ...prev, messages };
        });
        break;
      }
      case 'node:changed-files': {
        touch({});
        const nodeId = event.node?.nodeId;
        if (!nodeId || event.changedFiles.length === 0) break;
        setDetailedConversation(prev => {
          if (!prev || prev.id !== event.conversationId) return prev;
          const index = prev.messages.findLastIndex(message => message.processNodeId === nodeId);
          if (index < 0) return prev;
          const messages = [...prev.messages];
          messages[index] = {
            ...messages[index],
            changedFiles: event.changedFiles.map(({ path, status }) => ({ path, status })),
          };
          return { ...prev, messages };
        });
        break;
      }
      case 'usage':
        setLiveStats(prev => ({
          // Match the durable header meter: cached input is provider throughput,
          // not fresh work. Cache writes remain counted as fresh input.
          totalTokens: (prev?.totalTokens ?? 0) + Math.max(
            0,
            (event.totalTokens || 0) - (event.cacheReadTokens || 0),
          ),
          ...(prev?.tokensNotReported || event.notReported ? { tokensNotReported: true } : {}),
          activeNode: prev?.activeNode ?? null,
          startedAt: prev?.startedAt ?? Date.now(),
          lastEventAt: Date.now(),
        }));
        break;
      case 'node:enter':
        touch({ activeNode: event.node?.nodeName || event.node?.nodeId || null });
        if (event.node?.nodeId) {
          const nodeId = event.node.nodeId;
          touchActivity(draft => { draft.byNode[nodeId] = { kind: 'active', ts: Date.now() }; });
          setSseVisitedNodeIds(prev => prev.has(nodeId) ? prev : new Set(prev).add(nodeId));
        }
        break;
      case 'resource:read':
      case 'resource:write': {
        // Light up both the acting node (if attributed) and the resource
        // artifact itself (matched by server+uri or run-artifact name in the
        // canvas). resource:write also bumps resourceVersion so the run-data
        // panel refetches.
        const kind = event.type === 'resource:read' ? 'read' as const : 'write' as const;
        if (
          event.type === 'resource:write'
          && event.source === 'tool-result'
          && event.toolCallId
          && event.uri.startsWith('flujo://run/')
          && event.conversationId === currentConversationIdRef.current
        ) {
          const toolCallId = event.toolCallId;
          const captured: CapturedToolResource = {
            uri: event.uri,
            ...(typeof event.size === 'number' ? { size: event.size } : {}),
            ...(event.mimeType ? { mimeType: event.mimeType } : {}),
          };
          setCapturedResourcesByToolCall((prev) => {
            const current = prev[toolCallId];
            if (
              current?.uri === captured.uri
              && current.size === captured.size
              && current.mimeType === captured.mimeType
            ) return prev;
            return { ...prev, [toolCallId]: captured };
          });
        }
        if (
          event.type === 'resource:write'
          && event.source === 'snapshot'
          && event.snapshot
          && event.node?.nodeId
          && event.conversationId === currentConversationIdRef.current
        ) {
          const nodeId = event.node.nodeId;
          const root = event.snapshot.root;
          setCanvasStateOwnerId(event.conversationId);
          setCanvasState((prev) => openCanvasApp(prev, {
            serverName: 'filesystem',
            uri: 'ui://devcanvas/diff',
            instanceKey: `snapshot::${nodeId}::${root}`,
            toolName: 'snapshot_diff',
            resultContent: JSON.stringify({
              snapshotDiff: {
                nodeId,
                nodeName: event.node?.nodeName,
                root,
                startSnapshot: event.snapshot?.startSnapshot,
                endSnapshot: event.snapshot?.endSnapshot,
                changedFiles: event.snapshot?.changedFiles,
                resourceUri: event.uri,
              },
            }),
            updateId: event.seq,
          }, Date.now(), Number.MAX_SAFE_INTEGER).state);
        }
        touchActivity(draft => {
          const now = Date.now();
          if (event.node?.nodeId) {
            draft.byNode[event.node.nodeId] = {
              kind: kind === 'read' ? 'resource-read' : 'resource-write',
              ts: now,
            };
          }
          if (event.server && event.uri) {
            draft.byResource[resourceActivityKey(event.server, event.uri)] = { kind, ts: now };
          }
          if (event.name) {
            draft.byResourceName[event.name] = { kind, ts: now };
          }
          if (kind === 'write') draft.resourceVersion = draft.resourceVersion + 1;
        });
        touch({});
        break;
      }
      case 'workflow:update':
        refreshWorkflows();
        break;
      case 'todo:update':
        // Full current list (not a delta) — replace wholesale so a late-joining
        // client rebuilds the checklist from the ring buffer (issue #259).
        setCurrentTodos(event.todos ?? []);
        touch({});
        break;
      case 'tool:call':
        touch({ activeNode: event.name });
        break;
      case 'subflow:start':
        touch({ activeNode: `↳ ${event.subflowName || event.subflowId}` });
        break;
      case 'handoff':
        touch({ activeNode: `→ ${event.toNodeId}` });
        break;
      case 'run:awaiting_approval':
        // Only surface the approval prompt for the conversation actually being
        // viewed. A background run (or a stale stream) emitting this event must
        // not bleed its pending tool calls into whatever conversation is on
        // screen — that previously showed the wrong conversation's prompt and
        // made Reject target the wrong conversation.
        {
          const open = unansweredToolCalls(event.pendingToolCalls || [], answeredToolCallIdsRef.current);
          if (event.conversationId && event.conversationId === currentConversationIdRef.current) {
            setPendingToolCalls(open);
          }
          if (event.conversationId) patchConversationStatus(event.conversationId,
            open?.length ? 'awaiting_tool_approval' : 'running');
        }
        break;
      case 'run:awaiting_elicitation':
        // Same bleed-prevention rule as awaiting_approval: only surface for the
        // viewed conversation.
        if (ownsPendingInputUpdate) {
          const base = { elicitationId: event.elicitationId, message: event.message, serverName: event.serverName };
          setPendingElicitation(event.mode === 'url' && event.url
            ? { ...base, mode: 'url', url: event.url }
            : { ...base, mode: 'form', requestedSchema: event.requestedSchema ?? { type: 'object', properties: {} } });
        }
        break;
      case 'run:elicitation_cancelled':
      case 'run:elicitation_resolved':
        if (ownsPendingInputUpdate) {
          setPendingElicitation((pending) => cancelPendingElicitation(pending, event.elicitationId));
          void refreshPendingInputs(event.conversationId);
        }
        break;
      case 'run:awaiting_question':
        // Same bleed-prevention rule as awaiting_approval/elicitation: only
        // surface for the conversation currently being viewed (issue #258).
        if (ownsPendingInputUpdate) {
          setPendingQuestion({
            questionId: event.questionId,
            questions: event.questions,
          });
        }
        break;
      case 'run:question_resolved':
        if (ownsPendingInputUpdate) {
          setPendingQuestion((pending) => clearPendingQuestion(pending, event.questionId));
          void refreshPendingInputs(event.conversationId);
        }
        break;
      case 'breakpoint:hit':
      case 'run:paused':
        // Flip the UI to paused; the awaited POST response carries the full
        // debugState (trace + current node) and populates the debugger panel.
        setIsLoading(false);
        if (eventConversationId) {
          markConvRunning(eventConversationId, false);
          patchConversationStatus(eventConversationId, 'paused_debug');
          updateConversationDebugger(eventConversationId, {
            isDebugPaused: true,
            debugSessionActive: true,
            debugAttaching: false,
          });
        }
        break;
      case 'run:done':
        if (event.conversationId) {
          markConvRunning(event.conversationId, false);
          patchConversationStatus(event.conversationId, event.status);
        }
        // Issue #383: a client that missed the mid-stream `error` event (e.g.
        // reconnected mid-run) still learns why, straight from `run:done`.
        if (event.status === 'error' && event.error && event.conversationId === currentConversationIdRef.current) {
          setErrorInfo(event.error);
        }
        // A finished run waits for nothing: clear its prompts.
        if (ownsPendingInputUpdate) {
          setPendingElicitation(null);
          setPendingQuestion(null);
          setPendingToolCalls(null);
        }
        // The live-view teardown (indicator, stream, input gate) belongs to
        // the run this client is tracking. Events normally only arrive from
        // that run's stream, but a straggler for another conversation (e.g. a
        // late event applied after the user started a run elsewhere) must not
        // dismantle the newer run's live view.
        if (!releaseLiveView(event.conversationId)) break;
        // Only refresh the view if this run is the one being viewed (a
        // background run must not hijack the displayed conversation).
        if (event.conversationId && event.conversationId === currentConversationIdRef.current) {
          fetchDetailedConversation(event.conversationId); // also reconciles the list summary/title
        } else {
          // A background run finished: silently refresh the list so its
          // server-generated title and sort order show up, without disturbing
          // the current selection or view.
          fetchConversations(undefined, { silent: true });
        }
        break;
      case 'recovery:transition':
        if (event.conversationId) {
          const cancelled = event.recovery.classification === 'cancelled';
          if (cancelled) markConversationStopped(event.conversationId, true);
          setConversationList(prev => {
            const idx = prev.findIndex(c => c.id === event.conversationId);
            if (idx === -1) return prev;
            const next = [...prev];
            next[idx] = { ...next[idx], recovery: event.recovery };
            return next;
          });
          setDetailedConversation(prev => (
            prev?.id === event.conversationId ? { ...prev, recovery: event.recovery } : prev
          ));
        }
        break;
      case 'recovery:retry':
        // NOT terminal: the server is waiting out a bounded provider session /
        // rate limit before replaying the same call. Keep the conversation
        // running (so the input stays gated and Stop stays live) and show a
        // countdown instead of the terminal error banner. The frontend never
        // re-issues the request when the countdown hits zero — the server owns
        // the timer and the replay.
        if (event.conversationId) {
          setRetryWait({
            conversationId: event.conversationId,
            attempt: event.attempt,
            maxAttempts: event.maxAttempts,
            retryAt: event.retryAt,
          });
          patchConversationStatus(event.conversationId, 'running');
        }
        touch({}); // a deliberate wait is activity, not a stall
        break;
      case 'error':
        setError(event.message || t('chat.page.executionError'));
        // Issue #383: carry the normalized code/status/class alongside the
        // plain message, when the backend sent one (older events without
        // `error` still work — errorInfo just stays null and the transient
        // alert falls back to the plain message).
        setErrorInfo(event.error ?? { message: event.message || t('chat.page.executionError') });
        break;
      default:
        touch({});
        break;
    }
  }, [enqueueModelDelta, enqueueToolProgress, fetchDetailedConversation, fetchConversations, flushModelDeltas, flushToolProgress, markConvRunning, patchConversationStatus, markConversationStopped, refreshPendingInputs, refreshWorkflows, releaseLiveView, t, updateConversationDebugger]);

  // The stream lost its place (a reset, or the browser gave up reconnecting).
  // Reload the chat: a confirmed run the server reports finished is let go
  // here, because its "done" event may already be behind the resume point;
  // anything else reconnects from `nextSeq` a few seconds later.
  const recoverLiveStream = useCallback(async (conversationId: string, nextSeq: number) => {
    const confirmed = serverConfirmedRunRef.current === conversationId;
    closeEventStream();
    pendingInputSnapshotGenerationRef.current++;
    pendingInputPositionRef.current = { conversationId, seq: -1 };
    const recoveryGeneration = eventStreamGenerationRef.current;
    try {
      const status = await fetchDetailedConversation(conversationId);
      if (eventStreamGenerationRef.current !== recoveryGeneration || currentConversationIdRef.current !== conversationId) return;
      if (confirmed && isFinishedRunStatus(status)) {
        markConvRunning(conversationId, false);
        releaseLiveView(conversationId);
        return;
      }
      setStreamRecovery({ conversationId, nextSeq, generation: recoveryGeneration });
    } catch (err) {
      log.warn('Failed to recover execution snapshot', { conversationId, err });
    }
  }, [closeEventStream, fetchDetailedConversation, markConvRunning, releaseLiveView]);

  // Open the SSE stream for a conversation and resolve once it is connected
  // (or after a short timeout). Callers await this BEFORE issuing the run's POST
  // so the subscription exists before the server emits any events — otherwise a
  // fast run can finish before the stream attaches and the live view sees
  // nothing. The browser auto-reconnects using Last-Event-ID to replay misses.
  const openEventStream: (conversationId: string, fromSeq?: number, replayOptions?: { activityOnly?: boolean }) => Promise<void> = useCallback((
    conversationId: string,
    fromSeq?: number,
    replayOptions?: { activityOnly?: boolean },
  ): Promise<void> => {
    closeEventStream();
    eventStreamConversationIdRef.current = conversationId;
    const streamGeneration = eventStreamGenerationRef.current;
    // Accept events at/after the replay position (fromSeq) or everything (-1).
    lastSeqRef.current = fromSeq !== undefined ? fromSeq - 1 : -1;
    // A stream opened from the live end comes before this page's own request.
    if (fromSeq === undefined) serverConfirmedRunRef.current = null;
    // Lane rows are rebuilt from the replay; without this, rows from a
    // previously-viewed conversation would merge with the replayed ones.
    setLiveLanes(EMPTY_LIVE_LANES);
    // Safety: never block the run for more than ~1.5s waiting to connect.
    return withDeadline(new Promise<void>((resolve) => {
      let settled = false;
      const settle = () => {
        if (!settled) {
          settled = true;
          resolve();
        }
      };
      try {
        eventSourceRef.current = chatService.subscribeToEvents(
          conversationId,
          {
            onEvent: (event) => {
              if (eventStreamGenerationRef.current === streamGeneration) {
                applyExecutionEvent(event, conversationId);
              }
            },
            onOpen: () => {
              settle();
              if (eventStreamGenerationRef.current === streamGeneration && currentConversationIdRef.current === conversationId) {
                // A backend restart has lost its in-memory mailboxes. Reset
                // this input cursor on each connection, without changing the
                // transcript/usage cursor, and reject GETs from an old connection.
                pendingInputSnapshotGenerationRef.current++;
                pendingInputPositionRef.current = { conversationId, seq: -1 };
                void refreshPendingInputs(conversationId);
              }
            },
            onReset: (control) => {
              settle();
              if (eventStreamGenerationRef.current !== streamGeneration) return;
              void recoverLiveStream(conversationId, control.nextSeq);
            },
            onClosed: () => {
              settle();
              if (eventStreamGenerationRef.current !== streamGeneration) return;
              void recoverLiveStream(conversationId, lastSeqRef.current + 1);
            },
          },
          fromSeq,
          replayOptions,
        );
      } catch (err) {
        log.error('Failed to open execution event stream', { conversationId, err });
        settle();
      }
    }), 1500, () => undefined);
  }, [applyExecutionEvent, closeEventStream, recoverLiveStream, refreshPendingInputs]);

  useTimeout(() => {
    const recovery = streamRecovery;
    setStreamRecovery(null);
    if (
      !recovery
      || eventStreamGenerationRef.current !== recovery.generation
      || currentConversationIdRef.current !== recovery.conversationId
    ) return;
    void openEventStream(recovery.conversationId, recovery.nextSeq, { activityOnly: true });
  }, streamRecovery ? 3000 : null, streamRecovery);

  // Re-attach to a run that is still in progress on the backend — e.g. after
  // navigating to another page (which unmounts Chat and tears down the stream)
  // and back, or selecting a conversation that is running in the background.
  // Without this the live indicator and streaming updates stay missing until a
  // full reload. Limited to 'running': restoring the 'awaiting_tool_approval'
  // and 'paused_debug' UIs needs pendingToolCalls/debugState, which the list
  // summary doesn't carry (would require the GET conversation route to return
  // them — tracked as a follow-up).
  useEffect(() => {
    if (
      eventStreamConversationIdRef.current
      && eventStreamConversationIdRef.current !== currentConversationId
    ) {
      if (loadingConversationIdRef.current === eventStreamConversationIdRef.current) {
        loadingConversationIdRef.current = null;
      }
      stopPolling();
      closeEventStream();
    }
  }, [currentConversationId, closeEventStream]);

  useEffect(() => {
    if (!currentConversationId) return;
    const isConversationRunning =
      currentConversationSummary?.status === 'running'
      || runningConvs.has(currentConversationId);
    if (!isConversationRunning) return;
    if (loadingConversationIdRef.current === currentConversationId) return; // already tracking
    // The user just Stopped this conversation: the server may briefly still
    // report 'running' while the live loop winds down. Re-attaching now would
    // resurrect the Stop banner the user just dismissed (and its replay would
    // clear the stop notice) — flickering until the run finalizes. The list
    // poll picks up the terminal status; a genuinely new run clears the flag
    // via run:start / the next send.
    if (stoppedConversationIdsRef.current.has(currentConversationId)) {
      log.debug('Skipping re-attach to a conversation the user just stopped', { conversationId: currentConversationId });
      return;
    }
    log.info('Re-attaching to in-progress run', { conversationId: currentConversationId });
    loadingConversationIdRef.current = currentConversationId; // guard re-entry before state commits
    serverConfirmedRunRef.current = currentConversationId;
    setIsLoading(true);
    setLoadingConversationId(currentConversationId);
    markConvRunning(currentConversationId, true);
    setLiveStats(prev => prev ?? { totalTokens: 0, activeNode: null, startedAt: Date.now(), lastEventAt: Date.now() });
    // The conversation GET already supplied the transcript. Rebuild only the
    // run controls/lanes/todos here; replaying every buffered message can push
    // megabytes through React before the live tail even attaches.
    void openEventStream(currentConversationId, 0, { activityOnly: true });
  }, [currentConversationId, currentConversationSummary?.status, runningConvs, markConvRunning, openEventStream]);

  // The sidebar reports the run on screen finished, yet its "done" never came
  // over this page's stream (lost in a reset, or the stream went quiet). After a
  // quiet spell, check with a fresh snapshot instead of spinning until a reload.
  const missedRunEndSuspect = isLoading && loadingConversationId === currentConversationId
    && isFinishedRunStatus(currentConversationSummary?.status)
    ? currentConversationId
    : null;
  useInterval(() => {
    if (!missedRunEndSuspect || missedRunEndCheckRef.current) return;
    if (serverConfirmedRunRef.current !== missedRunEndSuspect) return;
    if (Date.now() - lastEventAtRef.current < MISSED_RUN_END_QUIET_MS) return;
    missedRunEndCheckRef.current = true;
    void recoverLiveStream(missedRunEndSuspect, lastSeqRef.current + 1)
      .finally(() => { missedRunEndCheckRef.current = false; });
  }, missedRunEndSuspect ? MISSED_RUN_END_QUIET_MS : null);

  // Delete conversation
  const deleteConversation = async (conversationId: string) => {
    log.debug('Attempting to delete conversation', { conversationId });
    setError(null); // Clear previous general errors
    setErrorInfo(null); // Issue #383: keep errorInfo in sync with error

    // Store current selection and list in case we need to revert
    const previousSelectionId = currentConversationId;
    const previousList = conversationList;

    // Shield the optimistic removal from a list refresh racing the DELETE.
    // The id stays in the set after a successful delete on purpose: a LIST
    // response that was already in flight when the delete started can resolve
    // AFTER the DELETE and would otherwise re-add the row for one poll cycle.
    pendingDeleteIdsRef.current.add(conversationId);
    const wasLocalOnly = localOnlyConversationIdsRef.current.delete(conversationId);

    // Drop this client's live tracking of the conversation (stream, indicator,
    // input gating). The backend cancels any in-flight run as part of DELETE.
    if (loadingConversationIdRef.current === conversationId) {
      closeEventStream();
      setIsLoading(false);
      setLoadingConversationId(null);
      setLiveStats(null);
      setLiveLanes(EMPTY_LIVE_LANES);
      setRetryWait(null); // #400: no countdown for a conversation being deleted
    }
    markConvRunning(conversationId, false);
    debuggerArmedConversationIdsRef.current.delete(conversationId);
    debugStepInFlightConversationIdsRef.current.delete(conversationId);
    setDebuggerSessions((prev) => {
      if (!(conversationId in prev)) return prev;
      const next = { ...prev };
      delete next[conversationId];
      return next;
    });
    // Drop any queued (not-yet-sent) messages for the deleted conversation (#177).
    setQueuedMessages(prev => clearMsgQueue(prev, conversationId));

    // Optimistic UI update for the list
    const updatedList = previousList.filter((conv) => conv.id !== conversationId);
    setConversationList(updatedList);

    // If deleting the current one, clear the detailed view optimistically and handle selection locally
    let nextSelectionId: string | null = previousSelectionId;
    if (previousSelectionId === conversationId) {
      if (updatedList.length > 0) {
        // Select the new top item (most recent)
        nextSelectionId = updatedList[0].id;
        log.debug('Deleted current conversation, selecting next most recent', { nextSelectionId });
      } else {
        // No conversations left
        nextSelectionId = null;
        log.debug('Deleted last conversation, clearing selection');
      }
      setCurrentConversationId(nextSelectionId); // This will trigger useEffect to clear/update detailed view
    }
    // If deleting a non-selected conversation, nextSelectionId remains previousSelectionId

    try {
      await chatService.deleteConversation(conversationId);
      log.info('Successfully deleted conversation on backend', { conversationId });
      if (!wasLocalOnly) {
        loadedServerConversationCountRef.current = Math.max(
          0,
          loadedServerConversationCountRef.current - 1,
        );
        updateConversationPagination({
          ...conversationPaginationRef.current,
          total: Math.max(0, conversationPaginationRef.current.total - 1),
        });
      }
      unseededSplitTranscriptIdsRef.current.delete(conversationId);
      // No need to refetch here, optimistic update is sufficient
      // Selection is handled above

    } catch (err) {
      log.error('Error deleting conversation:', { conversationId, err });
      const detail = err instanceof ChatApiError
        ? chatApiErrorMessage(err)
        : err instanceof Error ? err.message : '';
      const deleteErrorMessage =
        t('chat.page.deleteFailed', { id: conversationId })
        + (detail ? ` (${detail})` : '');
      setError(deleteErrorMessage);
      setErrorInfo(null);
      const changedSelection = previousSelectionId === conversationId && nextSelectionId !== previousSelectionId;
      if (changedSelection || previousSelectionId !== currentConversationIdRef.current) {
        setPreservedSwitchError({
          targetConversationId: previousSelectionId,
          message: deleteErrorMessage,
        });
      }
      // Revert optimistic UI update — including the shields, so the restored
      // conversation is fetchable/pollable again.
      pendingDeleteIdsRef.current.delete(conversationId);
      if (wasLocalOnly) localOnlyConversationIdsRef.current.add(conversationId);
      setConversationList(previousList);
      setCurrentConversationId(previousSelectionId);
    }
  };

  // Bulk-delete a set of conversations (Delete All / Delete Visible from the
  // sidebar). Optimistically drops the rows locally; the polling loop reconciles
  // with the server. Mirrors deleteConversation's shielding so an in-flight LIST
  // response can't re-add rows for one poll cycle.
  const bulkDeleteConversations = async (ids: string[]) => {
    if (!ids.length) return;
    setError(null);
    setErrorInfo(null); // Issue #383: keep errorInfo in sync with error
    const idSet = new Set(ids);
    const previousList = conversationList;
    const previousSelectionId = currentConversationId;
    const localOnlyIds = new Set(
      ids.filter((id) => localOnlyConversationIdsRef.current.has(id)),
    );
    const loadedPersistedDeleted = previousList.filter(
      (conversation) => idSet.has(conversation.id) && !localOnlyIds.has(conversation.id),
    ).length;

    ids.forEach((id) => pendingDeleteIdsRef.current.add(id));
    ids.forEach((id) => localOnlyConversationIdsRef.current.delete(id));

    // If the currently viewed conversation is among the deleted set, drop this
    // client's live tracking of it (stream, loading indicator).
    const viewed = currentConversationIdRef.current;
    if (viewed && idSet.has(viewed) && loadingConversationIdRef.current === viewed) {
      closeEventStream();
      setIsLoading(false);
      setLoadingConversationId(null);
      setLiveStats(null);
      setLiveLanes(EMPTY_LIVE_LANES);
      setRetryWait(null); // #400: no countdown for a conversation being deleted
    }
    ids.forEach((id) => {
      markConvRunning(id, false);
      setQueuedMessages((prev) => clearMsgQueue(prev, id));
    });

    // Optimistic list update + deselect if the current conversation was deleted.
    setConversationList((prev) => prev.filter((c) => !idSet.has(c.id)));
    if (viewed && idSet.has(viewed)) {
      setCurrentConversationId(null);
    }

    try {
      const result = await chatService.deleteConversations(ids);
      log.info('Bulk delete succeeded', { requested: ids.length, ...result });
      ids.forEach((id) => unseededSplitTranscriptIdsRef.current.delete(id));
      loadedServerConversationCountRef.current = Math.max(
        0,
        loadedServerConversationCountRef.current - loadedPersistedDeleted,
      );
      const persistedRequested = ids.length - localOnlyIds.size;
      updateConversationPagination({
        ...conversationPaginationRef.current,
        total: Math.max(
          0,
          conversationPaginationRef.current.total - Math.min(result.deleted, persistedRequested),
        ),
      });
    } catch (err) {
      log.error('Bulk delete failed', { err });
      const bulkDeleteErrorMessage = t('chat.page.bulkDeleteFailed');
      setError(bulkDeleteErrorMessage);
      setErrorInfo(null);
      const changedSelection = Boolean(viewed && idSet.has(viewed) && previousSelectionId !== null);
      if (changedSelection || previousSelectionId !== currentConversationIdRef.current) {
        setPreservedSwitchError({
          targetConversationId: previousSelectionId,
          message: bulkDeleteErrorMessage,
        });
      }
      // Revert the optimistic update and shields, then re-sync from the server.
      ids.forEach((id) => pendingDeleteIdsRef.current.delete(id));
      localOnlyIds.forEach((id) => localOnlyConversationIdsRef.current.add(id));
      setConversationList(previousList);
      setCurrentConversationId(previousSelectionId);
    }
  };

  // Handle flow selection from the selector. If the conversation has already
  // been executed, switching flows means execution will restart on the new
  // flow's Start node — ask for confirmation first (Cancel keeps the current
  // flow). Fresh conversations switch immediately.
  const handleFlowSelect = (flowId: string) => {
    if (!currentConversationId) {
      log.warn('Cannot update flow: No conversation selected.');
      setError(t('chat.page.selectFirst'));
      return;
    }
    if (
      detailedConversation?.personaArchived
      || currentConversationSummary?.personaArchived
      || detailedConversation?.personaId
      || currentConversationSummary?.personaId
    ) {
      setError(t('chat.target.locked'));
      return;
    }
    // Remember the user's manual pick so the NEXT new conversation defaults to
    // it (issue #134, item 6). Quick-chat snapshot ids are not real flows.
    if (!isQuickChatFlowId(flowId)) {
      setLastPickedFlowId(flowId);
    }
    const currentFlowId = detailedConversation?.flowId ?? currentConversationSummary?.flowId ?? null;
    const hasMessages = (detailedConversation?.messages?.length ?? 0) > 0;
    if (hasMessages && currentFlowId && flowId !== currentFlowId) {
      log.debug('Flow switch on executed conversation — asking for confirmation', { flowId, currentFlowId });
      setPendingFlowSwitch(flowId);
      return;
    }
    applyFlowSelect(flowId);
  };

  // Apply a flow change (Persists via PATCH and updates local state)
  const applyFlowSelect = async (flowId: string) => {
    const targetConversationId = currentConversationId;
    log.debug('Flow selected, attempting to update', { flowId, currentConversationId: targetConversationId });
    setError(null); // Clear previous errors
    setErrorInfo(null); // Issue #383: keep errorInfo in sync with error

    if (!targetConversationId) {
      log.warn('Cannot update flow: No conversation selected.');
      setError(t('chat.page.selectFirst'));
      return;
    }

    const targetDetailed = detailedConversation?.id === targetConversationId ? detailedConversation : null;
    const previousSummary = conversationList.find((conv) => conv.id === targetConversationId) ?? null;
    const previousFlowId = targetDetailed?.flowId ?? previousSummary?.flowId ?? null;
    const previousQuickChatModelId = targetDetailed?.quickChatModelId;
    const previousModelOverrides = targetDetailed?.modelOverrides;
    const previousDetailedUpdatedAt = targetDetailed?.updatedAt;
    const optimisticUpdatedAt = Date.now();

    setDetailedConversation((prevDetailed) => {
      if (!prevDetailed || prevDetailed.id !== targetConversationId) return prevDetailed;
      return {
        ...prevDetailed,
        flowId,
        ...(!isQuickChatFlowId(flowId)
          ? { quickChatModelId: undefined, modelOverrides: undefined }
          : {}),
        updatedAt: optimisticUpdatedAt,
      };
    });
    setConversationList((prevList) =>
      prevList.map((conv) =>
        conv.id === targetConversationId
          ? {
              ...conv,
              flowId,
              ...(!isQuickChatFlowId(flowId)
                ? { quickChatModelId: undefined, modelOverrides: undefined }
                : {}),
              updatedAt: optimisticUpdatedAt,
            }
          : conv
      ).sort((a, b) => (b.lastUserMessageAt ?? b.updatedAt) - (a.lastUserMessageAt ?? a.updatedAt))
    );

    if (localOnlyConversationIdsRef.current.has(targetConversationId)) {
      return;
    }

    try {
      // Call the backend PATCH endpoint
      const updatedSummaryFromServer = await chatService.updateConversationFlow(targetConversationId, flowId);
      log.info('Successfully updated flowId on backend', { conversationId: targetConversationId, flowId });

      setDetailedConversation(prevDetailed => {
        if (prevDetailed && prevDetailed.id === targetConversationId) {
          log.debug('Confirming detailedConversation update from server response', { conversationId: targetConversationId, flowId: updatedSummaryFromServer.flowId });
          return {
            ...prevDetailed,
            flowId: updatedSummaryFromServer.flowId,
            quickChatModelId: updatedSummaryFromServer.quickChatModelId,
            modelOverrides: updatedSummaryFromServer.modelOverrides,
            updatedAt: updatedSummaryFromServer.updatedAt,
          };
        }
        log.debug('Skipping detailedConversation update, ID mismatch or null state', { currentDetailedId: prevDetailed?.id, targetId: targetConversationId });
        return prevDetailed;
      });

      setConversationList(prevList =>
        prevList.map(conv =>
          conv.id === targetConversationId
            ? updatedSummaryFromServer
            : conv
        ).sort((a, b) => (b.lastUserMessageAt ?? b.updatedAt) - (a.lastUserMessageAt ?? a.updatedAt))
      );

    } catch (err) {
      log.error('Error updating flowId on backend:', { conversationId: targetConversationId, flowId, err });
      if (currentConversationIdRef.current === targetConversationId) {
        let errorMsg = t('chat.page.updateAgentFailed');
        if (err instanceof ChatApiError) {
          errorMsg += ` (${chatApiErrorMessage(err)})`;
        } else if (err instanceof Error) {
          errorMsg += ` (${err.message})`;
        }
        setError(errorMsg);
      }

      setDetailedConversation((prevDetailed) => {
        if (!prevDetailed || prevDetailed.id !== targetConversationId) return prevDetailed;
        return {
          ...prevDetailed,
          flowId: previousFlowId,
          quickChatModelId: previousQuickChatModelId,
          modelOverrides: previousModelOverrides,
          ...(previousDetailedUpdatedAt !== undefined ? { updatedAt: previousDetailedUpdatedAt } : {}),
        };
      });
      setConversationList((prevList) =>
        prevList.map((conv) => {
          if (conv.id !== targetConversationId || !previousSummary) return conv;
          return {
            ...conv,
            flowId: previousSummary.flowId,
            quickChatModelId: previousSummary.quickChatModelId,
            modelOverrides: previousSummary.modelOverrides,
            updatedAt: previousSummary.updatedAt,
          };
        }).sort((a, b) => (b.lastUserMessageAt ?? b.updatedAt) - (a.lastUserMessageAt ?? a.updatedAt))
      );
    }
  };

  const handlePersonaSelect = (personaId: string, behaviorSlotKey: string) => {
    if (detailedConversation?.personaArchived || currentConversationSummary?.personaArchived) {
      setError(t('chat.target.locked'));
      return;
    }
    const selectedPersonaId = detailedConversation?.personaId ?? currentConversationSummary?.personaId;
    if (selectedPersonaId) {
      if (selectedPersonaId !== personaId) setError(t('chat.target.locked'));
      return;
    }
    // Starting a Persona chat always creates a distinct Persona-owned draft.
    // The previous Flow draft remains available, and adoption only happens once
    // the server confirms the Persona-aware POST.
    void createPersonaConversation(personaId, behaviorSlotKey);
  };

  // --- Conversation rename (issue #134, item 2) ---
  // Enter edit mode, seeding the draft with the current title.
  const beginEditTitle = () => {
    const current = detailedConversation?.title ?? currentConversationSummary?.title ?? '';
    setTitleDraft(current);
    setIsEditingTitle(true);
  };

  // Persist a rename (on Enter/blur). Optimistic update of both the detailed view
  // and the sidebar summary; the backend keeps updatedAt unchanged so a rename
  // does NOT re-sort the conversation to the top. Empty/unchanged titles are
  // no-ops; a failed PATCH rolls the title back.
  const commitEditTitle = async () => {
    const id = currentConversationId;
    setIsEditingTitle(false);
    if (!id) return;
    const summaryTitle = conversationList.find((c) => c.id === id)?.title;
    const previousTitle = (detailedConversation?.id === id ? detailedConversation.title : undefined)
      ?? summaryTitle
      ?? '';
    const newTitle = titleDraft.trim().slice(0, 200);
    if (!newTitle || newTitle === previousTitle) return;

    setDetailedConversation(prev => (prev && prev.id === id ? { ...prev, title: newTitle } : prev));
    setConversationList(prevList => prevList.map(c => (c.id === id ? { ...c, title: newTitle } : c)));
    if (localOnlyConversationIdsRef.current.has(id)) {
      return;
    }
    try {
      const updated = await chatService.updateConversationTitle(id, newTitle);
      setDetailedConversation(prev => (prev && prev.id === id ? { ...prev, title: updated.title } : prev));
      setConversationList(prevList => prevList.map(c => (c.id === id ? { ...c, title: updated.title } : c)));
    } catch (err) {
      log.warn('Failed to rename conversation', { conversationId: id, err });
      setDetailedConversation(prev => (prev && prev.id === id ? { ...prev, title: previousTitle } : prev));
      setConversationList(prevList => prevList.map(c => (c.id === id ? { ...c, title: previousTitle } : c)));
      if (currentConversationIdRef.current === id) {
        setError(t('chat.page.renameFailed'));
      }
    }
  };


  // Handle sending a message
  const handleSendMessage = async (
    content: string,
    attachments: Attachment[] = [],
    opts?: {
      fromQueue?: boolean;
      nodeOverride?: string | null;
      queuedId?: string;
      mcpSkillSelections?: McpSkillSelection[];
    },
  ) => {
    if (!content.trim() && attachments.length === 0) return;
    // One time for everything this send creates (steering, queued or new message).
    // eslint-disable-next-line react-hooks/purity -- this handler runs only when a message is sent; the compiler cannot follow this long handler and treats it as render code
    const sentAt = Date.now();
    if (!detailedConversation) {
       log.error("Cannot send message, detailed conversation not loaded.");
       setError(t('chat.page.detailsMissing'));
       if (currentConversationIdRef.current) emitBigTutorialEvent({ type: 'chat-run-status', conversationId: currentConversationIdRef.current, status: 'error' });
       return;
    }

    // A run is already in flight for this conversation. Two ways to handle the
    // message, in order of preference:
    //
    //  1. MID-RUN STEERING — hand it straight to the live run (POST /inject) so
    //     the model sees it on its next turn. This is the point of typing while
    //     the agent works: it is usually a correction, and a correction that
    //     arrives after the run has finished going the wrong way is worthless.
    //  2. QUEUE (issue #177) — park it and auto-send once the conversation is
    //     idle. Still the right behaviour when the message can't be steering:
    //     it carries attachments (the inject endpoint takes text only) or the
    //     user picked a specific node for it (that's a new turn, not a nudge),
    //     or the run turned out to have already ended.
    //
    // Messages arriving from the drain (fromQueue) skip this gate entirely so
    // they actually send. The approval / debug-pause gates keep the input
    // disabled, so we never reach here while blocked.
    if (!opts?.fromQueue && runningConvs.has(detailedConversation.id)) {
      const convId = detailedConversation.id;
      const canSteer = attachments.length === 0 && !nodeOverride;
      if (canSteer) {
        const messageId = uuidv4();
        const { delivered } = await chatService.injectMessage(convId, content, messageId);
        if (delivered) {
          // Optimistic bubble under the SAME id the backend will use, so the
          // canonical copy merges into it when the run folds the message in
          // (dedupe in the live view is by message id) instead of duplicating.
          const steeringMessage: ChatMessage = {
            id: messageId,
            role: 'user',
            content,
            timestamp: sentAt,
          };
          updateDetailedConversationState({
            ...detailedConversation,
            messages: [...detailedConversation.messages, steeringMessage],
          });
          log.debug('Run in progress — injected steering message into the live run', {
            conversationId: convId,
            messageId,
          });
          return;
        }
        // The run ended between the last render and this POST. Fall through and
        // send it as a normal turn rather than queueing it behind nothing.
        log.debug('Steering rejected (run no longer live) — sending as a normal turn', { conversationId: convId });
      } else {
        const queued: QueuedMessage = {
          id: uuidv4(),
          content,
          attachments,
          // Capture the one-shot node pick now so it applies only to THIS message.
          nodeOverride: nodeOverride ?? null,
          mcpSkillSelections: selectedMcpSkillSelections,
          timestamp: sentAt,
        };
        setQueuedMessages(prev => enqueueMsg(prev, convId, queued));
        setNodeOverride(null);
        log.debug('Run in progress — queued message (not steerable)', {
          conversationId: convId,
          queuedId: queued.id,
          reason: attachments.length > 0 ? 'attachments' : 'node-override',
        });
        return;
      }
    }

    log.debug('Sending message', { conversationId: detailedConversation.id, contentLength: content.length, attachmentsCount: attachments.length });

    // Determine the appropriate processNodeId for the user message
    let nodeIdToAssign: string | undefined = undefined;
    const existingMessages = detailedConversation.messages;
    const isFirstUserMessage = !existingMessages.some(msg => msg.role === 'user');
    const currentFlowId = detailedConversation.flowId;

    // A queued message carries the node pick captured at enqueue time; a live
    // send reads the current one-shot nodeOverride state (and clears it).
    const manualNode = opts?.fromQueue ? (opts.nodeOverride ?? null) : nodeOverride;
    // Persona targeting resolves its immutable Behavior only inside the
    // trusted dispatcher. The browser must not infer a Flow or node authority.
    if (detailedConversation.personaId) {
      if (!opts?.fromQueue) setNodeOverride(null);
    } else if (manualNode) {
      // The user manually picked a node in the chat input's node picker: the
      // message resumes execution there. One-shot — consumed by this send.
      nodeIdToAssign = manualNode;
      if (!opts?.fromQueue) setNodeOverride(null);
      log.debug(`Assigning manually picked node ID to user message: ${nodeIdToAssign}`);
    } else if (isFirstUserMessage) {
      // For the first user message, use the start node ID from the current flow
      const currentFlow = flows.find(f => f.id === currentFlowId);
      const startNode = getStartNode(currentFlow);
      if (startNode) {
        nodeIdToAssign = startNode.id;
        log.debug(`Assigning start node ID to first user message: ${nodeIdToAssign}`);
      } else {
        log.warn(`Could not find start node for flow ${currentFlowId}. User message will not have a processNodeId.`);
      }
    } else if (currentConversationSummary?.status === 'error') {
      // Post-error new message (issue #151): do NOT inherit the most recent
      // *successful* assistant's node. After an error the errored node wrote no
      // message, so the last assistant message belongs to an EARLIER node/turn —
      // a stale target that makes the backend resume at the wrong place. Re-drive
      // the turn from the flow start node instead; the backend then replays the
      // turn from its full-history entry node (see runFlow issue #151 block).
      const currentFlow = flows.find(f => f.id === currentFlowId);
      const startNode = getStartNode(currentFlow);
      if (startNode) {
        nodeIdToAssign = startNode.id;
        log.debug(`Post-error message: re-driving turn from start node ID: ${nodeIdToAssign}`);
      } else {
        log.warn(`Could not find start node for post-error message in flow ${currentFlowId}. User message will not have a processNodeId.`);
      }
    } else {
      // For subsequent messages, use the processNodeId from the most recent assistant message
      for (let i = existingMessages.length - 1; i >= 0; i--) {
        const msg = existingMessages[i];
        if (msg.role === 'assistant' && msg.processNodeId) {
          nodeIdToAssign = msg.processNodeId;
          log.debug(`Assigning last assistant node ID to user message: ${nodeIdToAssign}`);
          break;
        }
      }

      // Fallback: If no prior assistant message had a processNodeId, try to use the start node
      if (!nodeIdToAssign) {
        const currentFlow = flows.find(f => f.id === currentFlowId);
        const startNode = getStartNode(currentFlow);
        if (startNode) {
          nodeIdToAssign = startNode.id;
          log.debug(`No prior assistant node ID found, falling back to start node ID: ${nodeIdToAssign}`);
        } else {
          log.warn(`Could not find start node for fallback in flow ${currentFlowId}. User message will not have a processNodeId.`);
        }
      }
    }

    // Create user message with the determined processNodeId
    const userMessage: ChatMessage = {
      id: uuidv4(),
      role: 'user',
      content,
      timestamp: sentAt,
      attachments: attachments.length > 0 ? attachments : undefined,
      processNodeId: nodeIdToAssign // Assign the determined processNodeId
    };

    // Optimistically update detailed conversation state
    const updatedDetailedConv = {
      ...detailedConversation,
      messages: [...detailedConversation.messages, userMessage]
    };
    updateDetailedConversationState(updatedDetailedConv); // Use the callback

    // A Persona draft intentionally has no Flow selected; metadata.personaId
    // routes it through the trusted dispatcher instead.
    if (updatedDetailedConv.personaId || updatedDetailedConv.flowId) {
      const turnMcpSkillSelections = opts?.fromQueue
        ? opts.mcpSkillSelections
        : selectedMcpSkillSelections;
      const success = await sendToChatCompletions(updatedDetailedConv, {
        appendMessage: userMessage,
        mcpSkillSelections: turnMcpSkillSelections,
      });
      // Refresh conversation list after successful send? Only if title/timestamp changed significantly.
      // The backend updates the timestamp, so the list will re-sort on next fetch.
      // Let's skip explicit refetch here unless needed.
      // if (success) {
      //   await fetchConversations(currentConversationId); // Refetch list, keeping current selection
      // }
    } else {
      setError(t('chat.page.chooseAgent'));
      emitBigTutorialEvent({ type: 'chat-run-status', conversationId: updatedDetailedConv.id, status: 'error' });
      // Revert optimistic update?
       setDetailedConversation(detailedConversation); // Revert to previous detailed state
    }
  };

  // Handle a conversation run response (from the OpenAI completion call, or the
  // respond/debug REST endpoints), including debug-paused state. `data` is the
  // parsed response body.
  const handleApiResponse = useCallback((data: ChatApiResponse, request: RunRequest) => {
    const { conversationId } = request;
    log.verbose('Handling API response data', JSON.stringify(data));

    // A newer request for this conversation went out while this one was open,
    // so this reply is about an earlier run. The newer run owns the running
    // state, the live view and the debugger armed for it (#1451).
    if (!runRequestsRef.current.isNewest(request)) {
      log.debug('Ignoring a reply about an earlier run', { conversationId, status: data.status });
      return false;
    }

    // Keep the per-conversation running set in sync from the response status, for
    // every funnel (send/edit/respond/debug). Only 'running' keeps the input
    // disabled here; awaiting-approval / paused-debug are handled by the
    // viewed-conversation gates (pendingToolCalls / isDebugPaused).
    markConvRunning(conversationId, data.status === 'running');

    // This funnel also resolves for conversations the user has since navigated
    // away from (the blocking POST of a run that finished in the background).
    // Global, view-owning state — the live indicator/stream (tracked) and the
    // approval prompt/debug panel (viewed) — must only be touched when this
    // response's conversation still owns it; otherwise conversation A's ending
    // dismantles conversation B's live view.
    const isTracked = loadingConversationIdRef.current === conversationId;
    const isViewed = currentConversationIdRef.current === conversationId;

    // --- Check for Debug Paused State ---
    if (data.status === 'paused_debug' && data.debugState) {
      const nextDebugState = data.debugState;
      log.info('API Response: Paused for debugging', { conversationId });
      updateConversationDebugger(conversationId, (current) => ({
        ...current,
        debugState: nextDebugState,
        isDebugPaused: true,
        debugSessionActive: true,
        debugAttaching: false,
        debugDetaching: false,
        breakpoints: nextDebugState.breakpoints ?? current.breakpoints,
      }));
      if (!isViewed) {
        patchConversationStatus(conversationId, 'paused_debug');
        if (isTracked) {
          setIsLoading(false);
          setLoadingConversationId(null);
          closeEventStream();
          stopPolling();
        }
        return true;
      }
      setIsLoading(false); // Stop general loading indicator
      setLoadingConversationId(null);
      closeEventStream();
      stopPolling(); // Stop any active polling
      // Update detailed conversation from debug state if needed (e.g., messages)
      setDetailedConversation(prev => {
        if (prev?.id === conversationId && nextDebugState.messages) {
          if (JSON.stringify(prev.messages) !== JSON.stringify(nextDebugState.messages) || prev.status !== 'paused_debug') {
             log.debug("Updating detailed conversation messages from debug state");
             return { ...prev, status: 'paused_debug', messages: nextDebugState.messages, updatedAt: nextDebugState.updatedAt };
          }
        }
        return prev;
      });
      // Update conversation list status, title, and flowId from debug state
      setConversationList(prevList => prevList.map(c =>
        c.id === conversationId
          ? {
              ...c,
              title: nextDebugState.title ?? c.title,
              flowId: nextDebugState.flowId ?? c.flowId,
              status: 'paused_debug' as ConversationListItem['status'],
              updatedAt: nextDebugState.updatedAt
            }
          : c
      ).sort((a, b) => (b.lastUserMessageAt ?? b.updatedAt) - (a.lastUserMessageAt ?? a.updatedAt)));
      return true;
    } else if (data.status === 'completed' || data.status === 'error') {
      const keepArmed = debuggerArmedConversationIdsRef.current.has(conversationId);
      updateConversationDebugger(conversationId, {
        debuggerRequested: keepArmed,
        executeInDebugger: keepArmed,
        debugAttaching: false,
        debugDetaching: false,
        isDebugPaused: false,
        debugState: null,
        debugSessionActive: false,
        breakpoints: [],
      });
      if (isViewed) {
        log.info(`API Response: Execution completed or errored (Status: ${data.status}). Hiding debugger panel.`, { conversationId });
        emitBigTutorialEvent({ type: 'chat-run-status', conversationId, status: data.status });
      }
    } else {
       const targetPaused = Boolean(debuggerSessionsRef.current[conversationId]?.isDebugPaused);
       log.debug(`API Response: Status is '${data.status}'. Debugger panel visibility unchanged (currently ${targetPaused ? 'visible' : 'hidden'}).`, { conversationId });
    }

    // --- Handle Standard Completion/Polling Response ---
    // Assuming 'data' might be a full Conversation object from polling or a completion response
    if (data.messages && data.conversation_id === conversationId) {
       // --- Timestamp Validation ---
       const validatedMessages = data.messages.map((msg, index: number) => {
         if (typeof msg.timestamp !== 'number' || isNaN(msg.timestamp)) {
           log.warn(`Invalid timestamp found in message index ${index} from API response. Defaulting to Date.now().`, { conversationId, messageId: msg.id, invalidTimestamp: msg.timestamp });
           return { ...msg, timestamp: Date.now() };
         }
         return msg;
       });
       // --- End Timestamp Validation ---

       // Update detailed conversation state from standard response/polling
       setDetailedConversation(prevDetailed => {
         let newState = prevDetailed; // Start with the previous state
         if (prevDetailed?.id === conversationId) {
           // Compare validated messages
           const messagesChanged = JSON.stringify(prevDetailed.messages) !== JSON.stringify(validatedMessages);
           if (messagesChanged) {
             log.info('API Response/Polling: Updating detailed conversation messages', { conversationId, newMessageCount: validatedMessages.length });
             // Use updatedAt from response if available, otherwise keep existing
             newState = { ...prevDetailed, messages: validatedMessages, updatedAt: data.updatedAt || prevDetailed.updatedAt }; // Use validated messages
           }
         }
         // Log *after* determining the newState, whether it changed or not
         log.debug('Polling: setDetailedConversation callback executed.', {
           conversationId,
           messagesChanged: newState !== prevDetailed, // Log if the state object reference changed
           newMessageCount: newState?.messages?.length ?? 'N/A' // Log the message count of the state being set
         });
         return newState; // Return the determined state (either old or new)
       });
    }

    // Update pending tool calls based on standard response/polling data
    if (data.status === 'awaiting_tool_approval') {
      log.info('API Response/Polling: Pausing for tool approval', { conversationId });
      // The approval prompt belongs to the viewed conversation only — same
      // bleed rule as the SSE run:awaiting_approval handler. A reply that
      // arrives after the person pressed Stop must not bring the card back (#1284).
      if (isViewed && !stoppedConversationIdsRef.current.has(conversationId)) {
        setPendingToolCalls(unansweredToolCalls(data.pendingToolCalls || [], answeredToolCallIdsRef.current));
      }
      if (isTracked) {
        setIsLoading(false); // Stop loading indicator
        setLoadingConversationId(null);
        closeEventStream();
        stopPolling();
      }
    } else if (data.status === 'completed' || data.status === 'error') {
      log.info('API Response/Polling: Stopping due to final status', { conversationId, status: data.status });
      if (isTracked) {
        stopPolling();
        setIsLoading(false);
        setLoadingConversationId(null);
        closeEventStream();
      }
      if (data.status === 'error') {
         // Handle OpenAI compatible error structure
         const lastResponseError = typeof data.lastResponse === 'object' && data.lastResponse !== null
           && typeof data.lastResponse.error === 'string'
           ? data.lastResponse.error
           : undefined;
         const errorMessage = data.error?.message || lastResponseError || t('chat.page.unknownExecutionError');
         // A user Stop ends the run as a cancellation error: present it neutrally
         // (the "stopped" banner) rather than flashing a red failure.
         if (CANCELLED_MESSAGE_RE.test(errorMessage) || stoppedConversationIdsRef.current.has(conversationId)) {
           markConversationStopped(conversationId, true);
           if (isViewed) {
             setError(null);
             setErrorInfo(null);
           }
           log.info('API Response/Polling: Execution cancelled by user', { conversationId });
         } else {
           if (isViewed) {
             setError(errorMessage);
           }
           log.error('API Response/Polling: Execution resulted in error', { conversationId, error: data.error || data.lastResponse });
         }
      }
      // Fetch final state one last time for completed/error. (For a background
      // conversation this resolves to a silent list refresh — the detail fetch
      // itself refuses to clobber the viewed conversation.)
      fetchDetailedConversation(conversationId);
    } else if (data.status === 'running' && !debuggerSessionsRef.current[conversationId]?.isDebugPaused) {
       // If status is running and we are NOT paused for debug, clear pending calls and continue polling/loading
       if (isViewed) setPendingToolCalls(null);
       if (isTracked && !pollingIntervalRef.current) { // Restart polling if it stopped
          setIsLoading(true); // Ensure loading indicator is on
       }
    } else {
       // Other statuses or conditions
       if (isViewed) setPendingToolCalls(null); // Clear pending calls for safety
    }

    // Update conversation list status, title, and flowId from standard response/polling with type assertion
    if (data.conversation_id === conversationId) { // Update if the ID matches, regardless of status presence
       setConversationList(prevList => prevList.map(c =>
         c.id === conversationId
           ? {
               ...c,
               // Update fields from the response data if they exist
               title: data.title ?? c.title, // Use new title if available, else keep old
               flowId: data.flowId ?? c.flowId, // Use new flowId if available, else keep old
               status: data.status as ConversationListItem['status'] ?? c.status, // Use new status if available, else keep old
               updatedAt: data.updatedAt || c.updatedAt // Always update timestamp
             }
           : c
       ).sort((a, b) => (b.lastUserMessageAt ?? b.updatedAt) - (a.lastUserMessageAt ?? a.updatedAt))); // Re-sort based on potentially new timestamp
    }


    return false; // Indicate standard response was handled
  }, [setDetailedConversation, setPendingToolCalls, setIsLoading, setError, setConversationList, fetchDetailedConversation, closeEventStream, markConvRunning, patchConversationStatus, markConversationStopped, t, updateConversationDebugger]);


  // Function to stop polling (legacy interval; live updates now use SSE)
  // The live event stream is opened imperatively at run start (see
  // sendToChatCompletions / debug handlers) so it is connected before events
  // are emitted. Here we only ensure it is torn down when the component unmounts.
  useEffect(() => {
    return () => {
      closeEventStream();
    };
  }, [closeEventStream]);

  // (The 1s elapsed/"stuck" tick lives inside LiveRunIndicator — keeping it
  // here re-rendered every message bubble once per second during a run.)

  const saveSplitConversation = async (
    conversation: Conversation,
    onServerCreated: () => void,
  ) => {
    const isPersonaConversation = Boolean(conversation.personaId);
    const created = await chatService.createConversation({
      id: conversation.id,
      title: conversation.title,
      flowId: isPersonaConversation ? null : conversation.flowId,
      ...(conversation.personaId ? { personaTargetId: conversation.personaId } : {}),
      ...(conversation.personaId && conversation.personaBehaviorSlotKey
        ? { personaBehaviorSlotKey: conversation.personaBehaviorSlotKey }
        : {}),
      createdAt: conversation.createdAt,
      updatedAt: conversation.updatedAt,
    });
    onServerCreated();
    if (isQuickChatFlowId(conversation.flowId)) {
      const { quickChatModelId, modelOverrides } = conversation;
      if (
        quickChatModelId
        && (
          quickChatModelId !== created?.quickChatModelId
          || JSON.stringify(modelOverrides ?? null) !== JSON.stringify(created?.modelOverrides ?? null)
        )
      ) {
        await chatService.updateConversationQuickChatConfig(conversation.id, {
          quickChatModelId,
          modelOverrides: modelOverrides ?? null,
        });
      }
      if (created?.flowId) {
        const { flowId } = created;
        setDetailedConversation((prev) => (prev?.id === created.id ? { ...prev, flowId } : prev));
        setConversationList((prev) => prev.map((item) => (item.id === created.id ? { ...item, flowId } : item)));
      }
    }
  };

  // Send conversation to chat completions API
  // Returns true on success, false on error
  const sendToChatCompletions = async (
    conversation: Conversation,
    options?: {
      appendMessage?: ChatMessage;
      processNodeId?: string;
      mcpSkillSelections?: McpSkillSelection[];
    },
  ): Promise<boolean> => {
    // Persona drafts intentionally carry no flowId; their trusted target is
    // sent separately in metadata and resolved only by the dispatcher.
    if (!conversation?.id || (!conversation.personaId && !conversation.flowId) || !openaiRef.current) {
       log.error("Cannot send to completions: Missing conversation ID or target.", { id: conversation?.id, flowId: conversation?.flowId, personaId: conversation?.personaId });
       setError(t('chat.page.agentMissing'));
       return false;
    }

    // Retry/edit paths intentionally replace or reuse history. If Chat only
    // hydrated a suffix, resolve the complete durable projection before that
    // operation so a bounded UI snapshot can never truncate server history.
    if (!options?.appendMessage && conversation.transcriptWindow?.truncated) {
      try {
        conversation = await chatService.getConversation(conversation.id);
      } catch (error) {
        log.error('Could not hydrate history required for transcript mutation', {
          conversationId: conversation.id,
          error,
        });
        setError(t('chat.page.detailsLoadFailed', { id: conversation.id }));
        return false;
      }
    }

    // Normal turns send only the new message. The server owns authoritative
    // history and appends it atomically; uploading/rebuilding every prior turn
    // here made click-to-request latency grow with conversation length. A local
    // split has not been persisted yet, so its first send intentionally carries
    // the inherited transcript once.
    const appendOnly = Boolean(
      options?.appendMessage
      && !localOnlyConversationIdsRef.current.has(conversation.id)
      && !unseededSplitTranscriptIdsRef.current.has(conversation.id),
    );

    const request = runRequestsRef.current.begin(conversation.id);
    const shouldDebugConversation = Boolean(
      debuggerSessionsRef.current[conversation.id]?.executeInDebugger
      || debuggerArmedConversationIdsRef.current.has(conversation.id),
    );
    // Reset pending calls and error before sending
    if (currentConversationIdRef.current === conversation.id) {
      setPendingToolCalls(null);
      setError(null);
      setErrorInfo(null); // Issue #383: keep errorInfo in sync with error
      setIsLoading(true); // Set loading true for the API call itself
      setLoadingConversationId(conversation.id); // Scope the live indicator to this conversation
      loadingConversationIdRef.current = conversation.id;
      setLiveStats({ totalTokens: 0, activeNode: null, startedAt: Date.now(), lastEventAt: Date.now() });
    }
    markConvRunning(conversation.id, true);
    patchConversationStatus(conversation.id, 'running');
    markConversationStopped(conversation.id, false);
    const wasLocalOnly = localOnlyConversationIdsRef.current.delete(conversation.id);
    await quickChatConfig.settled(conversation.id);

    if (currentConversationIdRef.current === conversation.id) {
      await openEventStream(conversation.id);
    }

    let success = false; // Track if API call itself succeeded
    let persistedSplitOnServer = false;

    try {
      if (wasLocalOnly) {
        await saveSplitConversation(conversation, () => {
          persistedSplitOnServer = true;
        });
      }
      // Resolve the model string sent to /v1/chat/completions.
      // Quick-Chats (issue #61) carry an in-memory flow SNAPSHOT on the
      // conversation state and their flowId (quickchat-<id>) is NOT in the flows
      // store, so there is nothing to look up: the backend ignores the model for
      // an existing conversation and resolves the flow from the snapshot. A
      // stable, non-"model-" label keeps it on the flow path.
      let modelName: string;
      if (conversation.personaId) {
        modelName = 'flow-Persona';
        log.debug('Sending Persona-targeted chat to completions', {
          personaId: conversation.personaId,
          conversationId: conversation.id,
        });
      } else if (isQuickChatFlowId(conversation.flowId)) {
        modelName = 'flow-Quick Chat';
        log.debug('Sending quick chat to completions', { flowId: conversation.flowId, conversationId: conversation.id });
      } else {
        if (!conversation.flowId) throw new Error('Conversation Flow is missing.');
        // Look up the flow by ID to get its name
        const flow = await flowService.getFlow(conversation.flowId);
        if (!flow) {
          throw new Error(`Flow with ID ${conversation.flowId} not found`);
        }
        modelName = `flow-${flow.name}`;
        log.debug('Sending to chat completions', { flowId: conversation.flowId, flowName: flow.name, conversationId: conversation.id });
      }

      // Prepare messages for the API from the detailed conversation.
      // depth>0 messages are nested subflow steps served by the backend's
      // projection for display only — they are never part of the parent
      // transcript and must not be sent back as history.
      const messages = (appendOnly && options?.appendMessage
        ? [options.appendMessage]
        : conversation.messages)
        .filter(msg => !msg.disabled && !((msg.depth ?? 0) > 0))
        .map(msg => {
          // Collapse text/doc/audio to a string or, for image attachments, a
          // multipart array (so vision models receive the image).
          const content = buildApiContent(msg);

          // Include processNodeId in the message object if it exists
          const processNodeId = msg.processNodeId;
          // Carry the client message id/timestamp: the backend preserves them,
          // so the canonical copy keeps the SAME id as the optimistic bubble
          // and the live view merges instead of duplicating (dedupe is by id).
          const identity = { id: msg.id, timestamp: msg.timestamp };

          // Create properly typed message based on role
          if (msg.role === 'user') {
            // For user messages, include processNodeId as a custom property
            return {
              role: 'user',
              content,
              ...identity,
              processNodeId // Include processNodeId if it exists
            } as OpenAI.ChatCompletionUserMessageParam & { id?: string; timestamp?: number; processNodeId?: string };
          }
          if (msg.role === 'assistant') {
            return {
              role: 'assistant',
              content,
              tool_calls: msg.tool_calls,
              toolPayloads: msg.toolPayloads,
              ...identity,
              processNodeId // Include processNodeId if it exists
            } as OpenAI.ChatCompletionAssistantMessageParam & { id?: string; timestamp?: number; processNodeId?: string };
          }
          if (msg.role === 'system') {
            return {
              role: 'system',
              content,
              ...identity,
              processNodeId // Include processNodeId if it exists
            } as OpenAI.ChatCompletionSystemMessageParam & { id?: string; timestamp?: number; processNodeId?: string };
          }
          if (msg.role === 'tool') {
            if (!msg.tool_call_id) {
              return {
                role: 'user',
                content: typeof content === 'string' ? `Tool result: ${content}` : content,
                ...identity,
                processNodeId // Include processNodeId if it exists
              } as OpenAI.ChatCompletionUserMessageParam & { id?: string; timestamp?: number; processNodeId?: string };
            }
            return {
              role: 'tool',
              content,
              tool_call_id: msg.tool_call_id,
              toolPayloads: msg.toolPayloads,
              ...identity,
              processNodeId // Include processNodeId if it exists
            } as OpenAI.ChatCompletionToolMessageParam & { id?: string; timestamp?: number; processNodeId?: string };
          }
          // Fallback
          return {
            role: 'user',
            content,
            ...identity,
            processNodeId // Include processNodeId if it exists
          } as OpenAI.ChatCompletionUserMessageParam & { id?: string; timestamp?: number; processNodeId?: string };
        });

      debuggerArmedConversationIdsRef.current.delete(conversation.id);
      const completion = await openaiRef.current.chat.completions.create({
        model: modelName,
        messages,
        stream: false,
        metadata: (() => {
            const appContexts = mcpAppContextsByConversationRef.current.get(conversation.id);
            const personaRouting = personaChatRoutingMetadata(conversation);
            const meta: ChatCompletionMetadata = {
                flujo: "true",
                requireApproval: requireApproval ? "true" : undefined,
                flujodebug: shouldDebugConversation ? "true" : undefined, // Add flujodebug flag
                conversationId: conversation.id, // Pass the correct ID
                compactToolPayloads: "true",
                appendMessages: appendOnly ? "true" : undefined,
                processNodeId: options?.processNodeId,
                ...personaRouting,
                // Undefined means "retain backend state"; only a hydrated or
                // explicitly updated map is sent. This prevents navigation from
                // accidentally clearing a conversation with `{}`.
                mcpAppContexts: appContexts === undefined
                  ? undefined
                  : JSON.stringify(appContexts),
                mcpSkills: options?.mcpSkillSelections?.length
                  ? JSON.stringify(options.mcpSkillSelections)
                  : undefined,
            };
            // Ensure only defined string values are included
            const filteredMeta: { [key: string]: string } = {};
            if (meta.flujo) filteredMeta.flujo = meta.flujo;
            if (meta.requireApproval) filteredMeta.requireApproval = meta.requireApproval;
            if (meta.flujodebug) filteredMeta.flujodebug = meta.flujodebug; // Include flujodebug
            if (meta.conversationId) filteredMeta.conversationId = meta.conversationId;
            if (meta.compactToolPayloads) filteredMeta.compactToolPayloads = meta.compactToolPayloads;
            if (meta.appendMessages) filteredMeta.appendMessages = meta.appendMessages;
            if (meta.processNodeId) filteredMeta.processNodeId = meta.processNodeId;
            if (meta.personaId) filteredMeta.personaId = meta.personaId;
            if (meta.behaviorSlotKey) filteredMeta.behaviorSlotKey = meta.behaviorSlotKey;
            if (meta.mcpAppContexts !== undefined) {
              filteredMeta.mcpAppContexts = meta.mcpAppContexts;
            }
            if (meta.mcpSkills !== undefined) {
              filteredMeta.mcpSkills = meta.mcpSkills;
            }
            return filteredMeta;
        })()
      });

      log.debug('Chat completion initial response received', { completionId: completion.id });
      success = true; // API call itself succeeded
      unseededSplitTranscriptIdsRef.current.delete(conversation.id);

      // --- Normalize completion data for the shared response handler ---
      const responseData: ChatApiResponse = {
          // Ensure essential fields for handleApiResponse are present
          status: (completion as OpenAI.ChatCompletion & ChatApiResponse).status || 'completed',
          conversation_id: conversation.id,
          messages: (completion as OpenAI.ChatCompletion & ChatApiResponse).messages || conversation.messages,
          pendingToolCalls: (completion as OpenAI.ChatCompletion & ChatApiResponse).pendingToolCalls,
          debugState: (completion as OpenAI.ChatCompletion & ChatApiResponse).debugState,
          error: (completion as OpenAI.ChatCompletion & ChatApiResponse).error,
          lastResponse: (completion as OpenAI.ChatCompletion & ChatApiResponse).lastResponse,
          updatedAt: (completion as OpenAI.ChatCompletion & ChatApiResponse).updatedAt || Date.now()
      };

      const handledDebug = handleApiResponse(responseData, request);

      // If debug state was handled, polling is stopped by the handler
      // If not handled (standard response), start polling if needed (isLoading is true)
      if (!handledDebug && !pollingIntervalRef.current) {
         log.debug("Starting polling after initial non-debug response.");
         // Polling will be started by the useEffect based on isLoading=true
      } else if (handledDebug) {
         log.debug("Debug state handled, polling remains stopped.");
      }

    } catch (err: unknown) {
      // A user Stop cancels the in-flight completion, which rejects here. That is
      // not a failure to surface — the run already ended cleanly as cancelled,
      // and a neutral "stopped" banner covers it. Suppress the scary error path.
      if (isCancellationError(err) || stoppedConversationIdsRef.current.has(conversation.id)) {
        log.info('Chat completion cancelled by user', { conversationId: conversation.id });
        emitBigTutorialEvent({ type: 'chat-run-status', conversationId: conversation.id, status: 'error' });
        success = false;
        if (wasLocalOnly && !persistedSplitOnServer) {
          localOnlyConversationIdsRef.current.add(conversation.id);
        }
        markConvRunning(conversation.id, false);
        markConversationStopped(conversation.id, true);
        // Only tear down the live view if it still belongs to this run — the
        // user may have started a run in another conversation since, and its
        // stream/indicator must survive this one's ending.
        if (loadingConversationIdRef.current === conversation.id) {
          stopPolling();
          setIsLoading(false);
          setLoadingConversationId(null);
          closeEventStream();
          setError(null);
          setErrorInfo(null); // Issue #383: keep errorInfo in sync with error
        }
        return success;
      }
      log.error('Error calling chat completions API:', err);
      emitBigTutorialEvent({ type: 'chat-run-status', conversationId: conversation.id, status: 'error' });
      success = false; // API call failed

      // ... (keep existing detailed error handling) ...
      let errorMessage = 'An error occurred while sending the message.';
      if (err instanceof APIError) {
        errorMessage = `API Error: ${err.message} (Status: ${err.status})`;
        if (err.code) errorMessage += ` (Code: ${err.code})`;
        if (err.type) errorMessage += ` [Type: ${err.type}]`;
        log.verbose('APIError details', JSON.stringify(err));
      } else if (err instanceof OpenAIError) {
        errorMessage = `OpenAI Error: ${err.message}`;
        const nestedError = 'error' in err && err.error && typeof err.error === 'object'
          ? err.error as Record<string, unknown>
          : undefined;
        if (nestedError && typeof nestedError === 'object') {
          if (nestedError.code) errorMessage += ` (Code: ${nestedError.code})`;
          if (nestedError.type) errorMessage += ` [Type: ${nestedError.type}]`;
        }
        log.verbose('OpenAIError details', JSON.stringify(err));
      } else if (err instanceof ChatApiError) {
        // A backend REST error surfaced through chatService.
        errorMessage = `Error: ${chatApiErrorMessage(err)}`;
        if (err.status) errorMessage += ` (Status: ${err.status})`;
        log.verbose('ChatApiError details', JSON.stringify(err.body));
      } else if (err instanceof Error) {
        errorMessage = err.message;
      }
      if (currentConversationIdRef.current === conversation.id) {
        setError(errorMessage);
      }
      markConvRunning(conversation.id, false);
      // Same scoping as the cancel branch: this conversation's failure must
      // not dismantle a live view that now belongs to another conversation.
      if (loadingConversationIdRef.current === conversation.id) {
        stopPolling();
        setIsLoading(false); // Stop loading on error
        setLoadingConversationId(null);
        closeEventStream();
      }
      // The send failed — if the conversation was client-only (unsent split),
      // re-shield it so the list poll doesn't wipe it before a retry.
      if (wasLocalOnly && !persistedSplitOnServer) {
        localOnlyConversationIdsRef.current.add(conversation.id);
      }

    } finally {
      // Don't set isLoading false here if polling might still be needed
      // isLoading is managed by handleApiResponse or the polling useEffect
    }
    return success; // Return if the API call itself was successful
  };

  // Toggle message disabled state (operates on detailedConversation)
  const toggleMessageDisabled = (messageId: string) => {
    if (!detailedConversation) return;
    log.debug('Toggling message disabled state', { messageId });
    const updatedMessages = detailedConversation.messages.map(msg =>
      msg.id === messageId ? { ...msg, disabled: !msg.disabled } : msg
    );
    updateDetailedConversationState({
      ...detailedConversation,
      messages: updatedMessages
    });
  };

  // #97: stable MCP App -> conversation return channels. ui/message starts a
  // follow-up user turn. ui/update-model-context is deliberately separate: it
  // only replaces that app's wire context for a future turn.
  const handleSendMessageRef = useRef<typeof handleSendMessage | null>(null);
  useLayoutEffect(() => { handleSendMessageRef.current = handleSendMessage; });
  useEffect(() => {
    const listener = (event: Event) => {
      if (!isBigTutorialEvent(event) || event.detail.type !== 'send-example') return;
      const { conversationId, message } = event.detail;
      if (currentConversationIdRef.current !== conversationId) {
        emitBigTutorialEvent({ type: 'chat-run-status', conversationId, status: 'error' });
        return;
      }
      const send = handleSendMessageRef.current;
      if (!send) return;
      emitBigTutorialEvent({ type: 'chat-run-status', conversationId, status: 'running' });
      void send(message).catch(() => {
        emitBigTutorialEvent({ type: 'chat-run-status', conversationId, status: 'error' });
      });
    };
    window.addEventListener(BIG_TUTORIAL_EVENT, listener);
    return () => window.removeEventListener(BIG_TUTORIAL_EVENT, listener);
  }, []);
  const appCallbackConversationId = currentConversationId;
  const handleAppMessage = useCallback((text: string): boolean => {
    if (
      !appCallbackConversationId
      || currentConversationIdRef.current !== appCallbackConversationId
    ) return false;
    const send = handleSendMessageRef.current;
    if (!send) return false;
    void send(text);
    return true;
  }, [appCallbackConversationId]);
  const handleAppModelContext = useCallback((
    appKey: string,
    context: McpAppModelContext,
  ): boolean => {
    const capturedConversationId = appCallbackConversationId;
    if (
      !capturedConversationId
      || currentConversationIdRef.current !== capturedConversationId
    ) return false;
    const next = {
      ...(mcpAppContextsByConversationRef.current.get(capturedConversationId) ?? {}),
    };
    // An empty update clears this View's prior context.
    if (context.content === undefined && context.structuredContent === undefined) {
      delete next[appKey];
    } else {
      next[appKey] = context;
    }
    if (jsonUtf8ByteLength(next) > MAX_MCP_APP_CONTEXT_BYTES) {
      log.warn('Rejected oversized aggregate MCP App model context', {
        conversationId: capturedConversationId,
        appKey,
      });
      return false;
    }
    mcpAppContextsByConversationRef.current.set(capturedConversationId, next);
    return true;
  }, [appCallbackConversationId]);

  // --- #216: conversation-level docked MCP Apps canvas ---------------------
  // (its state is declared with the other screen state above)
  const handleCanvasLayoutChange = useCallback((next: CanvasDockLayout) => {
    setCanvasDockLayout((current) => (
      current.placement === next.placement
      && current.reservedWidth === next.reservedWidth
      && current.reservedHeight === next.reservedHeight
        ? current
        : next
    ));
  }, []);
  const pendingCanvasEvictionsRef = useRef<Set<string>>(new Set());
  const handleRegisterCanvasTeardown = useCallback((
    conversationId: string,
    appKey: string,
    callback: (() => Promise<void>) | null,
  ) => {
    const scopedKey = `${conversationId}\u0000${appKey}`;
    if (callback) canvasTeardownsRef.current.set(scopedKey, callback);
    else canvasTeardownsRef.current.delete(scopedKey);
  }, []);
  const handleRegisterInlineTeardown = useCallback((
    registrationKey: string,
    callback: (() => Promise<void>) | null,
  ) => {
    if (!appCallbackConversationId) return;
    handleRegisterCanvasTeardown(
      appCallbackConversationId,
      registrationKey,
      callback,
    );
  }, [appCallbackConversationId, handleRegisterCanvasTeardown]);

  // A View can enter the canvas only after its inline handshake declared pip
  // and either the View or user requested the transition.
  const handleOpenInCanvas = useCallback((info: CanvasLaunchInfo) => {
    const owner = currentConversationIdRef.current;
    if (!owner) return;
    const key = canvasKey(info.serverName, info.uri);
    // #375: an automatic open is gated by BOTH the per-app dismissal AND the
    // sticky "dock is collapsed" suppression flag; a defensive `healthy`
    // guard also blocks a frame that already failed its handshake/validation
    // from ever reaching the canvas. A manual (user-clicked) open always wins.
    if (!shouldOpenCanvasApp({
      automatic: Boolean(info.automatic),
      dismissed: readDismissedMcpAppKeys(owner).includes(key),
      suppressed: readAutoOpenSuppressed(owner),
      healthy: info.healthy,
    })) return;
    if (!info.automatic) {
      setMcpAppDismissed(owner, key, false);
      setAutoOpenMcpAppsSuppressed(owner, false);
    }
    setCanvasStateOwnerId(owner);
    setCanvasState((prev) => {
      // Temporarily permit one extra mounted host; the cap effect below awaits
      // the LRU victim's graceful teardown before removing it.
      const { state } = openCanvasApp(prev, info, Date.now(), Number.MAX_SAFE_INTEGER);
      return state;
    });
  }, [setAutoOpenMcpAppsSuppressed, setMcpAppDismissed]);
  /**
   * #375: collapsing the dock is an explicit "stop auto-opening" intent, not a
   * pure UI toggle — dismiss every currently-docked app AND suppress future
   * automatic opens. Expanding again only lifts the suppression; individual
   * apps stay dismissed until the user manually reopens them (manual open
   * already clears their own dismissal above).
   */
  const handleCanvasCollapseChange = useCallback((collapsedNow: boolean) => {
    const owner = currentConversationIdRef.current;
    if (!owner) return;
    if (collapsedNow) {
      writeMcpAppsDismissed(owner, canvasEntries(canvasState).map((e) => e.key), true);
      setAutoOpenMcpAppsSuppressed(owner, true);
    } else {
      setAutoOpenMcpAppsSuppressed(owner, false);
    }
  }, [canvasState, setAutoOpenMcpAppsSuppressed]);
  /**
   * #375: single "close all sandboxes" action — tears down every docked app
   * (real React unmount + `teardown()`, never a bare CSS hide), dismisses
   * them all, suppresses further automatic opens, and resets collapse so a
   * stale collapsed flag does not linger once the dock is empty.
   */
  const handleCloseAllCanvas = useCallback(() => {
    const owner = currentConversationIdRef.current;
    if (!owner) return;
    const keys = canvasEntries(canvasState).map((e) => e.key);
    if (keys.length === 0) return;
    writeMcpAppsDismissed(owner, keys, true);
    setAutoOpenMcpAppsSuppressed(owner, true);
    const pending = keys.map((key) => {
      const registered = canvasTeardownsRef.current.get(`${owner}\u0000${key}`);
      return registered ? registered() : Promise.resolve();
    });
    void Promise.allSettled(pending).finally(() => {
      if (currentConversationIdRef.current !== owner) return;
      setCanvasState((prev) => {
        let next = prev;
        for (const key of keys) next = closeCanvasApp(next, key);
        return next;
      });
    });
  }, [canvasState, setAutoOpenMcpAppsSuppressed]);
  const handleSelectCanvasTab = useCallback((key: string) => {
    setCanvasState((prev) => setActiveCanvasTab(prev, key));
  }, []);
  const handleCloseCanvasTab = useCallback((key: string) => {
    const owner = appCallbackConversationId;
    if (!owner) return;
    setMcpAppDismissed(owner, key, true);
    const registered = canvasTeardownsRef.current.get(`${owner}\u0000${key}`);
    const close = () => {
      if (currentConversationIdRef.current !== owner) return;
      setCanvasState((prev) => closeCanvasApp(prev, key));
    };
    if (registered) void registered().finally(close);
    else close();
  }, [appCallbackConversationId, setMcpAppDismissed]);

  // Reset the canvas when switching conversations (per-conversation surface).
  useKeyChange(currentConversationId, () => {
    setCanvasStateOwnerId(currentConversationId);
    setCanvasState(emptyCanvasState);
    setCanvasDockLayout({ placement: 'bottom', reservedWidth: 0, reservedHeight: 0 });
  });

  // Later results replace an already-open canvas View. New apps remain inline
  // until a pip-capable View/user explicitly requests the canvas transition.
  const canvasOrderKey = canvasState.order.join('|');
  useEffect(() => {
    const msgs = detailedConversation?.messages;
    if (
      !msgs ||
      !detailedConversation ||
      detailedConversation.id !== currentConversationId ||
      canvasStateOwnerId !== currentConversationId
    ) return;

    const toolCalls = new Map<string, OpenAI.ChatCompletionMessageFunctionToolCall>();
    for (const m of msgs) {
      if (m.role !== 'assistant' || !Array.isArray(m.tool_calls)) continue;
      for (const call of m.tool_calls) {
        if (call.type === 'function' && call.id) toolCalls.set(call.id, call);
      }
    }

    const latest = new Map<string, CanvasAppInput>();
    for (const m of msgs) {
      const ui = (m as FlujoChatMessage).ui;
      if (m.role === 'tool' && ui?.uri && ui?.serverName && typeof m.content === 'string') {
        const call = typeof m.tool_call_id === 'string' ? toolCalls.get(m.tool_call_id) : undefined;
        const input: CanvasAppInput = {
          serverName: ui.serverName,
          uri: ui.uri,
          toolName: ui.toolName ?? (call?.type === 'function' ? call.function.name : undefined),
          toolArgs: ui.toolArgs ?? (call?.type === 'function' ? call.function.arguments : undefined),
          resultContent: m.content,
          toolOwnerScope: ui.toolOwnerScope,
          cancelledReason: ui.cancelledReason,
          isError: ui.isError,
          updateId: m.id,
        };
        latest.set(`${ui.serverName}::${ui.uri}`, input);
      }
    }

    // eslint-disable-next-line react-hooks/set-state-in-effect -- updateCanvasApp stamps each refreshed View with the current time, which rendering may not read
    setCanvasState((prev) => {
      let next = prev;
      for (const key of next.order) {
        const entry = next.entries[key];
        const input = latest.get(key);
        if (
          entry
          && input
          && (
            input.updateId !== entry.latestToolUpdateId
            || input.toolOwnerScope !== entry.latestToolOwnerScope
            || input.toolArgs !== entry.latestToolArgs
            || (
              input.cancelledReason === undefined
              && input.resultContent !== entry.latestResultContent
            )
            || input.cancelledReason !== entry.latestToolCancelledReason
            || input.isError !== entry.latestToolIsError
          )
        ) {
          next = updateCanvasApp(next, input);
        }
      }
      return next;
    });
  }, [
    canvasOrderKey,
    canvasStateOwnerId,
    currentConversationId,
    detailedConversation?.id,
    detailedConversation?.messages,
  ]);

  // Enforce the live-host cap only after each LRU victim has acknowledged
  // ui/resource-teardown (or its one-second deadline elapsed).
  useEffect(() => {
    const owner = currentConversationId;
    if (
      !owner
      || canvasStateOwnerId !== owner
      || canvasState.order.length <= DEFAULT_CANVAS_TAB_CAP
    ) return;
    const { evicted } = enforceCap(
      canvasState,
      DEFAULT_CANVAS_TAB_CAP,
      canvasState.activeKey ?? undefined,
    );
    for (const key of evicted) {
      const scopedKey = `${owner}\u0000${key}`;
      if (pendingCanvasEvictionsRef.current.has(scopedKey)) continue;
      pendingCanvasEvictionsRef.current.add(scopedKey);
      log.info(`Canvas tab cap reached — gracefully evicting (LRU): ${key}`);
      const registered = canvasTeardownsRef.current.get(scopedKey);
      const pending = registered ? registered() : Promise.resolve();
      void pending.finally(() => {
        pendingCanvasEvictionsRef.current.delete(scopedKey);
        if (currentConversationIdRef.current !== owner) return;
        setCanvasState((previous) => closeCanvasApp(previous, key));
      });
    }
  }, [canvasState, canvasStateOwnerId, currentConversationId]);

  // Edit a message and re-send the conversation (operates on detailedConversation)
  const handleEditMessage = async (messageId: string, newContent: string, processNodeId?: string | null) => {
    if (!detailedConversation) return;
    log.debug('Editing message', { messageId, contentLength: newContent.length, processNodeId });

    let baseConversation = detailedConversation;
    if (baseConversation.transcriptWindow?.truncated) {
      try {
        baseConversation = await chatService.getConversation(baseConversation.id);
      } catch (error) {
        log.error('Could not load full transcript before editing', {
          conversationId: baseConversation.id,
          error,
        });
        setError(t('chat.page.sendEditedFailed'));
        return;
      }
      if (currentConversationIdRef.current !== baseConversation.id) return;
    }

    const messageIndex = baseConversation.messages.findIndex(msg => msg.id === messageId);
    if (messageIndex === -1) return;
    const updatedMessage: ChatMessage = {
      ...baseConversation.messages[messageIndex],
      content: newContent,
      timestamp: Date.now(),
      processNodeId: processNodeId || undefined,
    };
    const updatedDetailedConv: Conversation = {
      ...baseConversation,
      messages: [...baseConversation.messages.slice(0, messageIndex), updatedMessage],
      transcriptWindow: {
        truncated: false,
        loadedCount: messageIndex + 1,
        totalCount: messageIndex + 1,
        source: 'durable-log',
      },
    };
    updateDetailedConversationState(updatedDetailedConv);

    await sendToChatCompletions(updatedDetailedConv, {
      // Persona edits stay on the trusted target and do not accept caller
      // Process-node authority.
      processNodeId: updatedDetailedConv.personaId ? undefined : processNodeId || undefined,
    });
  };

  // Begin editing a message in the ChatInput (issue: editing moved out of the
  // bubble). Only user messages with string content are editable.
  const beginEditMessage = useCallback((messageId: string) => {
    const msg = detailedConversation?.messages.find(m => m.id === messageId);
    if (!msg || msg.role !== 'user' || typeof msg.content !== 'string') return;
    setEditingMessage({
      messageId,
      content: msg.content,
      nodeId: msg.processNodeId ?? (availableNodes[0]?.id ?? null),
    });
  }, [detailedConversation, availableNodes]);

  const handleEditingContentChange = useCallback((content: string) => {
    setEditingMessage(prev => (prev ? { ...prev, content } : prev));
  }, []);

  const handleEditingNodeChange = useCallback((nodeId: string | null) => {
    setEditingMessage(prev => (prev ? { ...prev, nodeId } : prev));
  }, []);

  // Plain function (not memoized): references handleEditMessage, which is
  // recreated each render — a useCallback would capture a stale copy.
  const handleSaveEditingMessage = () => {
    if (!editingMessage || !editingMessage.content.trim()) return;
    void handleEditMessage(editingMessage.messageId, editingMessage.content, editingMessage.nodeId || "");
    setEditingMessage(null);
  };

  const handleCancelEditingMessage = useCallback(() => setEditingMessage(null), []);

  // Split conversation at a message (creates new local conversation).
  //
  // `half` picks which side of the cut is kept:
  //   'head' → start … picked message (inclusive) — the original behaviour
  //   'tail' → picked message … end of the conversation
  const splitConversationAtMessage = (
    messageId: string,
    half: SplitHalf = 'head',
    source: Conversation | null = detailedConversation,
  ): string | null => {
    if (!source) return null;
    log.debug('Splitting conversation at message', { messageId, half });

    const messageIndex = source.messages.findIndex(msg => msg.id === messageId);
    if (messageIndex === -1) return null;

    const messagesBeforeSplit = buildSplitMessages(source.messages, messageIndex, half);

    // A tail split can end up empty once orphan tool results are dropped —
    // creating a blank conversation would only confuse.
    if (messagesBeforeSplit.length === 0) {
      log.debug('Split produced no messages — ignoring', { messageId, half });
      return null;
    }

    // Create a new *local* conversation based on the split
    const newId = uuidv4();
    const newSplitConversation: Conversation = {
      id: newId,
      title: t(half === 'head' ? 'chat.page.splitTitle' : 'chat.page.splitTailTitle', { title: source.title }),
      messages: messagesBeforeSplit,
      flowId: source.flowId,
      ...(source.quickChatModelId ? { quickChatModelId: source.quickChatModelId } : {}),
      ...(source.modelOverrides ? { modelOverrides: source.modelOverrides } : {}),
      ...(source.personaId ? { personaId: source.personaId } : {}),
      ...(source.personaBehaviorSlotKey
        ? { personaBehaviorSlotKey: source.personaBehaviorSlotKey }
        : {}),
      createdAt: Date.now(), // New creation time
      updatedAt: Date.now(),
    };

    // Add summary to list and select it
    const newSummary: ConversationListItem = {
       id: newId,
       title: newSplitConversation.title,
       flowId: newSplitConversation.flowId,
       ...(newSplitConversation.personaId ? { personaId: newSplitConversation.personaId } : {}),
       ...(newSplitConversation.personaBehaviorSlotKey
         ? { personaBehaviorSlotKey: newSplitConversation.personaBehaviorSlotKey }
         : {}),
       createdAt: newSplitConversation.createdAt,
       updatedAt: newSplitConversation.updatedAt,
    };
    // Client-only until the first message is sent: shields it from list
    // refreshes and skips the (would-404) detail fetch.
    localOnlyConversationIdsRef.current.add(newId);
    unseededSplitTranscriptIdsRef.current.add(newId);
    setConversationList(prevList => [newSummary, ...prevList].sort((a, b) => (b.lastUserMessageAt ?? b.updatedAt) - (a.lastUserMessageAt ?? a.updatedAt)));
    setCurrentConversationId(newId); // Select the new split conversation
    // The useEffect for currentConversationId will fetch details, but we can set it directly
    setDetailedConversation(newSplitConversation);
    setIsLoadingDetails(false);
    setDetailsError(null);
    // Note: This split conversation doesn't exist on the backend until a message is sent.
    return newId;
  };

  // Mirror of the above: keep the picked message through the END of the thread.
  const splitConversationFromMessage = (messageId: string) =>
    splitConversationAtMessage(messageId, 'tail');

  // Handle Approve/Reject Tool Call
  const handleToolResponse = async (action: 'approve' | 'reject', toolCallId: string) => {
    const conversationId = currentConversationId;
    if (!conversationId) return;
    // A second click on the same call (a double click, or one before the card
    // closed) is the answer already on its way, not a new request (#1284).
    if (answeredToolCallIdsRef.current.has(toolCallId)) return;
    log.info(`Handling tool response: ${action}`, { conversationId, toolCallId });

    rememberAnsweredToolCall(answeredToolCallIdsRef.current, toolCallId);
    const request = runRequestsRef.current.begin(conversationId);
    setPendingToolCalls((calls) => unansweredToolCalls(calls, answeredToolCallIdsRef.current));
    setIsLoading(true);
    setLoadingConversationId(conversationId);
    loadingConversationIdRef.current = conversationId;
    markConvRunning(conversationId, true);
    patchConversationStatus(conversationId, 'running');
    setError(null);
    setErrorInfo(null);
    await openEventStream(conversationId);

    try {
      const data = await chatService.respondToToolCall(conversationId, action, toolCallId);
      log.debug(`Tool response successful`, { conversationId, action, toolCallId });
      handleApiResponse(data, request);

    } catch (err) {
      if (isCancellationError(err) || stoppedConversationIdsRef.current.has(conversationId)) {
        log.info('Tool-response resume cancelled by user', { conversationId });
        markConversationStopped(conversationId, true);
        if (loadingConversationIdRef.current === conversationId) setIsLoading(false);
        markConvRunning(conversationId, false);
        return;
      }
      log.error(`Error sending tool response (${action})`, { conversationId, toolCallId, err });
      let errorMessage = action === 'approve' ? t('chat.page.approveFailed') : t('chat.page.rejectFailed');
      if (err instanceof ChatApiError) {
        errorMessage += ` (${chatApiErrorMessage(err)})`;
      } else if (err instanceof Error) {
        errorMessage += ` (${err.message})`;
      }
      if (currentConversationIdRef.current === conversationId) {
        setError(errorMessage);
      }
      if (loadingConversationIdRef.current === conversationId) setIsLoading(false);
      markConvRunning(conversationId, false);
      answeredToolCallIdsRef.current.delete(toolCallId);
      fetchDetailedConversation(conversationId);
    }
  };

  const handleApproveToolCall = (toolCallId: string) => {
    handleToolResponse('approve', toolCallId);
  };

  /**
   * Answer a waiting Human step (#1095). The answer is checked and saved first; a refusal
   * comes back to the card, which keeps what was typed. Once saved, the run goes on in
   * the background and this view follows it through the event stream. The same address
   * answers a step a sub-flow asked and a Persona's step (through its dispatcher).
   */
  const handleAnswerHumanStep = async (
    target: { toolCallId: string; requestId: string },
    action: 'approve' | 'reject',
    human: HumanAnswer,
  ): Promise<HumanTaskAnswerResult> => {
    const conversationId = currentConversationIdRef.current;
    if (!conversationId) return { ok: false, error: t('chat.humanStep.failed') };
    setError(null);
    setErrorInfo(null);
    // Listen before answering, so no event of the continued run can slip past.
    await openEventStream(conversationId);
    try {
      await chatService.answerHumanTask(target.requestId, action, { ...human, conversationId });
    } catch (err) {
      const body = err instanceof ChatApiError ? err.body as { code?: string; error?: string; fieldErrors?: Record<string, string> } | undefined : undefined;
      log.warn('Could not answer a Human step', { conversationId, requestId: target.requestId, err });
      return { ok: false, error: body?.error ?? t('chat.humanStep.failed'), fieldErrors: body?.fieldErrors };
    }
    rememberAnsweredToolCall(answeredToolCallIdsRef.current, target.toolCallId);
    if (currentConversationIdRef.current === conversationId) {
      setPendingToolCalls(null);
      setIsLoading(true);
      setLoadingConversationId(conversationId);
    }
    markConvRunning(conversationId, true);
    patchConversationStatus(conversationId, 'running');
    return { ok: true };
  };

  const handleRejectToolCall = (toolCallId: string) => {
    handleToolResponse('reject', toolCallId);
  };

  /**
   * Issue #357: abort ONE in-flight (stalling) tool call. Unlike Stop this keeps
   * the run alive — the backend answers the aborted call with a cancelled tool
   * result and the model continues — so no loading/stream state changes here;
   * the tool:result event updates the chip.
   */
  const handleCancelToolCall = async (toolCallId: string) => {
    if (!currentConversationId) return;
    log.info('Cancelling single tool call', { conversationId: currentConversationId, toolCallId });
    try {
      await chatService.cancelToolCall(currentConversationId, toolCallId);
    } catch (err) {
      log.warn('Failed to cancel tool call', { conversationId: currentConversationId, toolCallId, err });
    }
  };

  const respondToPendingInput = async (body: {
    action: 'elicitation-submit' | 'elicitation-done' | 'elicitation-decline' | 'elicitation-cancel' | 'question-answer' | 'question-decline';
    elicitationId?: string;
    questionId?: string;
    content?: Record<string, string | number | boolean | string[]>;
    answers?: string[][];
  }) => {
    const conversationId = currentConversationIdRef.current;
    if (!conversationId) return;
    setError(null);
    setErrorInfo(null);
    try {
      const response = await fetch(withWorkspaceUrl(`/v1/chat/conversations/${encodeURIComponent(conversationId)}/respond`), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (!response.ok) {
        const failure = await response.json().catch(() => ({})) as { error?: string };
        throw new Error(failure.error ?? 'Unable to respond to this request.');
      }
      if (currentConversationIdRef.current === conversationId) {
        setError(null);
        setErrorInfo(null);
        if (body.elicitationId) setPendingElicitation(pending => cancelPendingElicitation(pending, body.elicitationId!));
        if (body.questionId) setPendingQuestion(pending => clearPendingQuestion(pending, body.questionId!));
      }
    } catch (err) {
      log.warn('Failed to respond to pending input', { conversationId, action: body.action, err });
      if (currentConversationIdRef.current === conversationId) {
        setErrorInfo(null);
        // A fast repeated failure can batch with the clear above. Remount its
        // live alert so the identical guidance is announced again, once.
        setPendingInputErrorRevision(revision => revision + 1);
        setError(pendingInputErrorKeys[body.action]);
      }
    } finally {
      // Accepted input may reveal another concurrent mailbox. Invalid or stale
      // input must keep the actual current form instead of disappearing locally.
      await refreshPendingInputs(conversationId);
    }
  };

  const handleSubmitElicitation = async (
    elicitationId: string,
    content: Record<string, string | number | boolean | string[]>
  ) => respondToPendingInput({ action: 'elicitation-submit', elicitationId, content });

  const handleCancelElicitation = async (elicitationId: string) => {
    await respondToPendingInput({ action: 'elicitation-cancel', elicitationId });
  };

  const handleDeclineElicitation = async (elicitationId: string) => {
    await respondToPendingInput({ action: 'elicitation-decline', elicitationId });
  };

  const handleDoneElicitation = async (elicitationId: string) => {
    await respondToPendingInput({ action: 'elicitation-done', elicitationId });
  };

  const handleAnswerQuestion = async (questionId: string, answers: string[][]) => {
    await respondToPendingInput({ action: 'question-answer', questionId, answers });
  };

  const handleDeclineQuestion = async (questionId: string) => {
    await respondToPendingInput({ action: 'question-decline', questionId });
  };

  // --- Debugger Control Handlers ---
  // The live "paused"/"done" event of a step arrives before the step's own
  // reply, which brings the new stop; the step controls wait for the reply (#1647).
  const [stepRequestConversationId, setStepRequestConversationId] = useState<string | null>(null);
  const handleDebugStep = async () => {
    const conversationId = currentConversationId;
    if (!conversationId || !isDebugPaused || debugStepInFlightConversationIdsRef.current.has(conversationId)) return;
    debugStepInFlightConversationIdsRef.current.add(conversationId);
    setStepRequestConversationId(conversationId);
    const request = runRequestsRef.current.begin(conversationId);
    log.info('Handling debug step request', { conversationId });
    setIsLoading(true);
    setLoadingConversationId(conversationId);
    loadingConversationIdRef.current = conversationId;
    markConvRunning(conversationId, true);
    setError(null);
    setErrorInfo(null);
    try {
      await openEventStream(conversationId);
      const data = await chatService.debugStep(conversationId);
      handleApiResponse(data, request);
    } catch (err) {
      log.error('Error during debug step API call', { conversationId, err });
      if (currentConversationIdRef.current === conversationId) {
        setError(err instanceof Error ? err.message : t('chat.page.debugStepFailed'));
      }
      if (loadingConversationIdRef.current === conversationId) {
        setIsLoading(false);
      }
      markConvRunning(conversationId, false);
      updateConversationDebugger(conversationId, { isDebugPaused: false, debugState: null });
    } finally {
      debugStepInFlightConversationIdsRef.current.delete(conversationId);
      setStepRequestConversationId((prev) => (prev === conversationId ? null : prev));
    }
  };

  const handleDebugContinue = async () => {
    const conversationId = currentConversationId;
    if (!conversationId || !isDebugPaused) return;
    const request = runRequestsRef.current.begin(conversationId);
    log.info('Handling debug continue request', { conversationId });
    setIsLoading(true);
    setLoadingConversationId(conversationId);
    loadingConversationIdRef.current = conversationId;
    markConvRunning(conversationId, true);
    patchConversationStatus(conversationId, 'running');
    setDetailedConversation((prev) => (
      prev?.id === conversationId && prev.status === 'paused_debug'
        ? { ...prev, status: 'running' }
        : prev
    ));
    setError(null);
    setErrorInfo(null);
    debuggerArmedConversationIdsRef.current.delete(conversationId);
    updateConversationDebugger(conversationId, {
      debuggerRequested: false,
      debugAttaching: false,
      debugDetaching: false,
      executeInDebugger: false,
      isDebugPaused: false,
      debugState: null,
      debugSessionActive: false,
      breakpoints: [],
    });
    await openEventStream(conversationId);
    try {
      const data = await chatService.debugContinue(conversationId);
      handleApiResponse(data, request);
    } catch (err) {
      log.error('Error during debug continue API call', { conversationId, err });
      if (currentConversationIdRef.current === conversationId) {
        setError(err instanceof Error ? err.message : t('chat.page.debugContinueFailed'));
      }
      if (loadingConversationIdRef.current === conversationId) {
        setIsLoading(false);
      }
      markConvRunning(conversationId, false);
    }
  };

  // Replace the whole breakpoint set (context-menu actions: clear all, arm/
  // disarm the `tool:*` tool breakpoint, …). Optimistic, reverts on failure.
  const handleSetBreakpoints = useCallback(async (next: string[]) => {
    const conversationId = currentConversationId;
    if (!conversationId) return;
    const previous = debuggerSessionsRef.current[conversationId]?.breakpoints ?? [];
    updateConversationDebugger(conversationId, { breakpoints: next });
    try {
      await chatService.setBreakpoints(conversationId, next);
    } catch (err) {
      log.error('Failed to update breakpoints', { conversationId, err });
      updateConversationDebugger(conversationId, { breakpoints: previous });
    }
  }, [currentConversationId, updateConversationDebugger]);

  // Toggle a breakpoint on a node and persist it to the server.
  const handleToggleBreakpoint = useCallback(async (nodeId: string) => {
    const conversationId = currentConversationId;
    if (!conversationId) return;
    const currentBreakpoints = debuggerSessionsRef.current[conversationId]?.breakpoints ?? [];
    const next = currentBreakpoints.includes(nodeId)
      ? currentBreakpoints.filter(id => id !== nodeId)
      : [...currentBreakpoints, nodeId];
    updateConversationDebugger(conversationId, { breakpoints: next });
    try {
      await chatService.setBreakpoints(conversationId, next);
    } catch (err) {
      log.error('Failed to update breakpoints', { conversationId, err });
      updateConversationDebugger(conversationId, { breakpoints: currentBreakpoints });
    }
  }, [currentConversationId, updateConversationDebugger]);

  const handleAttachDebugger = useCallback(async (targetConversationId?: string) => {
    const conversationId = targetConversationId ?? currentConversationId;
    if (!conversationId) return;
    log.info('Attaching debugger to running conversation', { conversationId });
    updateConversationDebugger(conversationId, { debugAttaching: true });
    try {
      await chatService.attachDebugger(conversationId);
    } catch (err) {
      log.error('Failed to attach debugger', { conversationId, err });
      updateConversationDebugger(conversationId, { debugAttaching: false });
      if (currentConversationIdRef.current === conversationId) {
        setError(err instanceof Error ? err.message : t('chat.page.attachDebuggerFailed'));
      }
    }
  }, [currentConversationId, t, updateConversationDebugger]);

  const handleToggleDebugger = useCallback(() => {
    const conversationId = currentConversationId;
    if (!conversationId) return;
    const open = debuggerRequested || debugSessionActive || isDebugPaused;
    if (open) {
      void handleDebugCloseRef.current?.();
      return;
    }
    debuggerArmedConversationIdsRef.current.add(conversationId);
    updateConversationDebugger(conversationId, {
      debuggerRequested: true,
      executeInDebugger: true,
      debugDetaching: false,
    });
    const running =
      (isLoading && loadingConversationId === conversationId) ||
      runningConvs.has(conversationId) ||
      currentConversationSummary?.status === 'running';
    if (running) {
      if (!eventSourceRef.current || eventStreamConversationIdRef.current !== conversationId) {
        void openEventStream(conversationId);
      }
      void handleAttachDebugger(conversationId);
    }
  }, [
    debuggerRequested,
    debugSessionActive,
    isDebugPaused,
    isLoading,
    loadingConversationId,
    currentConversationId,
    runningConvs,
    currentConversationSummary?.status,
    handleAttachDebugger,
    openEventStream,
    updateConversationDebugger,
  ]);

  const handleStepOver = async () => {
    const conversationId = currentConversationId;
    if (!conversationId || !isDebugPaused || debugStepInFlightConversationIdsRef.current.has(conversationId)) return;
    debugStepInFlightConversationIdsRef.current.add(conversationId);
    setStepRequestConversationId(conversationId);
    const request = runRequestsRef.current.begin(conversationId);
    const startNodeId = debuggerSessionsRef.current[conversationId]?.debugState?.currentNodeId ?? debugState?.currentNodeId;
    setIsLoading(true);
    setLoadingConversationId(conversationId);
    loadingConversationIdRef.current = conversationId;
    markConvRunning(conversationId, true);
    setError(null);
    setErrorInfo(null);
    try {
      await openEventStream(conversationId);
      for (let i = 0; i < 50; i++) {
        const data = await chatService.debugStep(conversationId);
        const status = data?.status ?? data?.debugState?.status;
        const nodeId = data?.debugState?.currentNodeId;
        if (status !== 'paused_debug' || (nodeId && nodeId !== startNodeId)) {
          handleApiResponse(data, request);
          return;
        }
      }
      log.warn('Step Over hit iteration cap', { conversationId });
      if (loadingConversationIdRef.current === conversationId) {
        setIsLoading(false);
      }
      markConvRunning(conversationId, false);
    } catch (err) {
      log.error('Error during step over', { conversationId, err });
      if (currentConversationIdRef.current === conversationId) {
        setError(err instanceof Error ? err.message : t('chat.page.stepOverFailed'));
      }
      if (loadingConversationIdRef.current === conversationId) {
        setIsLoading(false);
      }
      markConvRunning(conversationId, false);
    } finally {
      debugStepInFlightConversationIdsRef.current.delete(conversationId);
      setStepRequestConversationId((prev) => (prev === conversationId ? null : prev));
    }
  };

  // Handle Cancel Request (Also used by Debugger)
  const handleCancelRequest = async () => {
    const conversationId = currentConversationId;
    if (!conversationId) return;
    log.info('Cancelling request', { conversationId });

    stopPolling();
    if (loadingConversationIdRef.current === conversationId || currentConversationIdRef.current === conversationId) {
      setIsLoading(false);
      setLoadingConversationId(null);
      loadingConversationIdRef.current = null;
      closeEventStream();
    }
    markConvRunning(conversationId, false);
    markConversationStopped(conversationId, true);
    patchConversationStatus(conversationId, 'error');
    setDetailedConversation((prev) => (
      prev?.id === conversationId && prev.status === 'paused_debug'
        ? { ...prev, status: 'error' }
        : prev
    ));
    debuggerArmedConversationIdsRef.current.delete(conversationId);
    updateConversationDebugger(conversationId, {
      debuggerRequested: false,
      debugAttaching: false,
      debugDetaching: false,
      executeInDebugger: false,
      isDebugPaused: false,
      debugState: null,
      debugSessionActive: false,
      breakpoints: [],
    });
    setPendingToolCalls(null);
    setPendingQuestion(null);
    setPendingElicitation(null);
    setRetryWait((prev) => (prev && prev.conversationId === conversationId ? null : prev));
    setError(null);
    setErrorInfo(null);

    try {
      await chatService.cancel(conversationId);
      log.debug('Cancel request sent successfully', { conversationId });
      await fetchDetailedConversation(conversationId);
    } catch (err) {
      log.error('Error sending cancel request', { conversationId, err });
      if (currentConversationIdRef.current === conversationId) {
        setError(t('chat.page.cancelFailed'));
      }
    }
  };

  // Stop ANY conversation's run (sidebar stop button) — not just the viewed
  // one. For the viewed conversation, delegate to handleCancelRequest so the
  // local live-run state (stream, polling, pending approvals) is torn down too;
  // for a background conversation there is no local state to tear down, so
  // just cancel server-side and refresh the sidebar statuses.
  const handleStopConversation = async (conversationId: string) => {
    if (conversationId === currentConversationId) {
      await handleCancelRequest();
      return;
    }
    log.info('Stopping background conversation', { conversationId });
    markConversationStopped(conversationId, true);
    try {
      await chatService.cancel(conversationId);
      markConvRunning(conversationId, false);
      // Parked runs are finalized by the cancel route immediately; a live run
      // flips on its next loop iteration — the lifecycle stream catches that.
      await fetchConversations(undefined, { silent: true });
    } catch (err) {
      log.error('Error stopping background conversation', { conversationId, err });
      setError(t('chat.page.cancelFailed'));
    }
  };

  const handleSubflowRecovery = async (scope: SubflowRecoveryScope) => {
    if (!currentConversationId || subflowRecoveryScope) return;
    const conversationId = currentConversationId;
    setSubflowRecoveryScope(scope);
    setError(null);
    setErrorInfo(null); // Issue #383: keep errorInfo in sync with error
    try {
      const result = await chatService.retrySubflowRecovery(conversationId, scope);
      if (result.failed.length > 0) {
        setError(result.failed.map((failure) => failure.error).join('\n'));
      } else {
        markConversationStopped(conversationId, false);
      }
      await Promise.all([
        fetchDetailedConversation(conversationId),
        fetchConversations(undefined, { silent: true }),
      ]);
      try {
        setSubflowRecoveryOptions(await chatService.getSubflowRecoveryOptions(conversationId));
      } catch {
        setSubflowRecoveryOptions(null);
      }
    } catch (err) {
      log.error('Subflow recovery failed', { conversationId, scope, err });
      setError(err instanceof Error ? err.message : t('chat.page.recoveryFailed'));
    } finally {
      setSubflowRecoveryScope(null);
    }
  };

  // Close the debugger = DETACH, not cancel.
  //
  // Closing used to call handleCancelRequest(), which killed the run: the panel
  // is the only UI that can resume a 'paused_debug' conversation, so dismissing
  // it while paused would have left the run parked forever with no way back.
  // Detaching resolves that properly instead: cancel a pending attach and clear
  // the breakpoints, then let a parked run finish on its own (debug/continue)
  // while the chat view takes over the live progress. A running run that has
  // not paused yet just keeps going. An idle/armed panel just closes; the
  // explicit Stop button in the debugger (and the live indicator) still
  // cancels a run.
  const handleDebugClose = useCallback(async () => {
    const conversationId = currentConversationId;
    const wasPaused = isDebugPaused;
    log.info('Closing debugger panel (detach)', { conversationId, wasPaused });
    if (!conversationId) return;
    debuggerArmedConversationIdsRef.current.delete(conversationId);
    updateConversationDebugger(conversationId, (current) => ({
      debuggerRequested: false,
      debugAttaching: false,
      debugDetaching: true,
      executeInDebugger: false,
      isDebugPaused: false,
      debugState: null,
      debugSessionActive: false,
      breakpoints: current.breakpoints,
    }));
    try {
      let pausedOnServer = false;
      try {
        ({ paused: pausedOnServer } = await chatService.detachDebugger(conversationId));
        updateConversationDebugger(conversationId, { breakpoints: [] });
      } catch (err) {
        log.error('Failed to detach the debugger', { conversationId, err });
      }
      if (!wasPaused && !pausedOnServer) {
        if (
          currentConversationSummary?.status === 'paused_debug'
          || viewedConversation?.status === 'paused_debug'
        ) {
          patchConversationStatus(conversationId, undefined);
          setDetailedConversation((prev) => (
            prev?.id === conversationId && prev.status === 'paused_debug'
              ? { ...prev, status: undefined }
              : prev
          ));
          void fetchDetailedConversation(conversationId);
        }
        return;
      }
      const request = runRequestsRef.current.begin(conversationId);
      markConvRunning(conversationId, true);
      patchConversationStatus(conversationId, 'running');
      setDetailedConversation((prev) => (
        prev?.id === conversationId && prev.status === 'paused_debug'
          ? { ...prev, status: 'running' }
          : prev
      ));
      if (currentConversationIdRef.current === conversationId) {
        setIsLoading(true);
        setLoadingConversationId(conversationId);
        loadingConversationIdRef.current = conversationId;
        await openEventStream(conversationId);
      }
      try {
        const data = await chatService.debugContinue(conversationId);
        handleApiResponse(data, request);
      } catch (err) {
        if (loadingConversationIdRef.current === conversationId) {
          setIsLoading(false);
        }
        markConvRunning(conversationId, false);
        if (err instanceof ChatApiError && err.status === 409) {
          void fetchDetailedConversation(conversationId);
          return;
        }
        log.error('Failed to resume run while detaching the debugger', { conversationId, err });
        if (currentConversationIdRef.current === conversationId) {
          setError(err instanceof Error ? err.message : t('chat.page.debugContinueFailed'));
        }
      }
    } finally {
      updateConversationDebugger(conversationId, { debugDetaching: false });
    }
  }, [
    currentConversationId,
    currentConversationSummary?.status,
    viewedConversation?.status,
    isDebugPaused,
    openEventStream,
    handleApiResponse,
    fetchDetailedConversation,
    markConvRunning,
    patchConversationStatus,
    t,
    updateConversationDebugger,
  ]);

  useEffect(() => {
    handleDebugCloseRef.current = handleDebugClose;
  }, [handleDebugClose]);

  useEffect(() => {
    if (!currentConversationId || debugState || debugDetaching || !isDebugPaused) return;
    const targetConversationId = currentConversationId;
    let cancelled = false;
    void (async () => {
      try {
        const data = await chatService.getDebugState(targetConversationId);
        if (
          cancelled
          || debuggerSessionsRef.current[targetConversationId]?.debugDetaching
          || !data?.debugState
        ) {
          return;
        }
        const hydratedDebugState = data.debugState as DebuggerStateView;
        const authoritativeStatus = (data.status || hydratedDebugState.status) as ConversationListItem['status'];
        if (authoritativeStatus !== 'paused_debug') {
          updateConversationDebugger(targetConversationId, {
            isDebugPaused: false,
            debugState: null,
            debugSessionActive: false,
            debugAttaching: false,
          });
          if (authoritativeStatus) {
            patchConversationStatus(targetConversationId, authoritativeStatus);
            setDetailedConversation((prev) => (
              prev?.id === targetConversationId ? { ...prev, status: authoritativeStatus } : prev
            ));
            markConvRunning(targetConversationId, authoritativeStatus === 'running');
          }
          return;
        }
        updateConversationDebugger(targetConversationId, {
          debugState: hydratedDebugState,
          debugSessionActive: true,
          isDebugPaused: true,
          debugAttaching: false,
          breakpoints: data.breakpoints ?? hydratedDebugState.breakpoints ?? [],
        });
      } catch (err) {
        log.error('Failed to hydrate debug state', { conversationId: targetConversationId, err });
      }
    })();
    return () => { cancelled = true; };
  }, [
    currentConversationId,
    debugState,
    debugDetaching,
    isDebugPaused,
    markConvRunning,
    patchConversationStatus,
    updateConversationDebugger,
  ]);

  const debugPanelOpen =
    (debuggerRequested || debugSessionActive || isDebugPaused) && !!currentConversationId;
  const debugPendingMode: 'armed' | 'attaching' = debugAttaching || isDebugPaused ? 'attaching' : 'armed';
  /** The Debugger button is "on" whenever the panel is showing in any form. */
  const debuggerOpen = debugPanelOpen;
  const debuggerAwaitsMessage = !debugState && !debugAttaching && !isDebugPaused;
  const debuggerFullScreen = (debuggerExpanded || isCompactLayout) && !debuggerAwaitsMessage;

  const handleDebuggerStepSelectionChange = useCallback((index: number) => {
    setDebuggerSelectedStepIndex(index);
    setDebuggerModelCallIndex(0);
    setSelectedModelTurnId(null);
    setModelTurnSnapshot(null);
    setModelTurnFollowLive(false);
    modelTurnFollowLiveRef.current = false;
  }, []);

  const debuggerTrace = debugState?.executionTrace ?? [];
  const activeDebuggerStepIndex = debuggerTrace.length === 0
    ? -1
    : debuggerSelectedStepIndex >= 0 && debuggerSelectedStepIndex < debuggerTrace.length
      ? debuggerSelectedStepIndex
      : debuggerTrace.length - 1;
  const activeDebuggerStep = activeDebuggerStepIndex >= 0
    ? debuggerTrace[activeDebuggerStepIndex]
    : undefined;
  const activeDebugBoundary = debugState?.debugBoundary;
  // The newest trace row and a pre-execution boundary describe the same live
  // cursor. Prefer the boundary snapshot there: it is prepared before the
  // Process node runs, so Wire view can inspect the upcoming request. Selecting
  // an older row still shows that historical row's recorded model call(s).
  const inspectingLiveDebugBoundary = !!activeDebugBoundary && (
    debuggerTrace.length === 0
    || debuggerSelectedStepIndex < 0
    || activeDebuggerStepIndex === debuggerTrace.length - 1
  );
  const boundaryModelInputs: ModelInputSnapshot[] =
    inspectingLiveDebugBoundary && activeDebugBoundary.modelInput
      ? [activeDebugBoundary.modelInput]
      : [];
  // Prefer the plural snapshots emitted for nodes that make multiple model
  // calls; retain the singular fallback for older saved traces.
  const debuggerModelInputs: ModelInputSnapshot[] = boundaryModelInputs.length > 0
    ? boundaryModelInputs
    : activeDebuggerStep?.modelInputs?.length
      ? activeDebuggerStep.modelInputs
      : activeDebuggerStep?.modelInput
        ? [activeDebuggerStep.modelInput]
        : [];
  const safeDebuggerModelCallIndex = debuggerModelInputs.length > 0
    ? Math.min(debuggerModelCallIndex, debuggerModelInputs.length - 1)
    : 0;
  const selectedDebuggerModelInput = debuggerModelInputs[safeDebuggerModelCallIndex];
  const selectedModelTurn = modelTurns.find(turn => turn.id === selectedModelTurnId);
  const archivedModelTurnAvailable = !!selectedModelTurn;
  const historicalWireViewAvailable = debugPanelOpen && !!debugState && (
    debuggerModelInputs.length > 0 || activeDebuggerStepIndex >= 0
  );
  const currentPreviewAvailable = !!selectedPreviewNodeId && !!currentConversationId;
  const wireViewAvailable = archivedModelTurnAvailable || historicalWireViewAvailable || currentPreviewAvailable;
  // The newest timeline position is a live cursor, not an archived boundary.
  // Model-turn snapshots are captured before dispatch, so rendering one here
  // would hide the assistant response produced by that dispatch. Only use the
  // archived canonical transcript after the user has moved into History.
  const showingArchivedChat =
    transcriptView === 'chat' && archivedModelTurnAvailable && !modelTurnFollowLive;
  const showingArchivedModelTurn = transcriptView === 'wire' && archivedModelTurnAvailable;
  const showingHistoricalWireView =
    transcriptView === 'wire' && !archivedModelTurnAvailable && historicalWireViewAvailable;
  const showingCurrentPreview =
    transcriptView === 'wire'
    && !archivedModelTurnAvailable
    && !historicalWireViewAvailable
    && currentPreviewAvailable;
  const showingWireView = showingArchivedModelTurn || showingHistoricalWireView || showingCurrentPreview;
  const selectedModelTurnChatMessages = useMemo(
    () => (modelTurnSnapshot && !isModelTurnInspection(modelTurnSnapshot) ? modelTurnSnapshot.canonicalMessages : [])
      .filter(message => message.role !== 'system') as ChatMessage[],
    [modelTurnSnapshot],
  );

  useKeyChange(Boolean(selectedModelTurn), () => {
    if (!selectedModelTurn) setModelTurnLoading(false);
  });
  useEffect(() => {
    if (!selectedModelTurn) return undefined;
    const cacheKey = `${selectedModelTurn.conversationId}:${selectedModelTurn.id}`;
    const cached = modelTurnDetailCacheRef.current.get(cacheKey);
    if (cached) {
      setModelTurnSnapshot(cached);
      setModelTurnError(null);
      setModelTurnLoading(false);
      return;
    }

    // Release the previously selected, durably archived snapshot before the
    // next response is parsed. Revisiting another marker reloads its history.
    modelTurnDetailCacheRef.current.clear();
    const controller = new AbortController();
    setModelTurnSnapshot(null);
    setModelTurnError(null);
    setModelTurnLoading(true);
    void chatService.getModelTurnInspection(
      selectedModelTurn.conversationId,
      selectedModelTurn.id,
      { signal: controller.signal },
    ).then(snapshot => {
      if (controller.signal.aborted) return;
      modelTurnDetailCacheRef.current.set(cacheKey, snapshot);
      setModelTurnSnapshot(snapshot);
    }).catch(error => {
      if (controller.signal.aborted) return;
      setModelTurnError(error instanceof Error ? error.message : 'Could not load this model turn.');
    }).finally(() => {
      if (!controller.signal.aborted) setModelTurnLoading(false);
    });
    return () => controller.abort();
  }, [selectedModelTurn, modelTurnRetry]);

  // Fetch only while the user is looking at the predictive wire view. Cleanup
  // aborts view-close, node-change, conversation-change, and unmount requests;
  // the monotonic id also rejects responses that race with cancellation.
  const wirePreviewWanted = Boolean(showingCurrentPreview && currentConversationId && selectedPreviewNodeId);
  useKeyChange(
    JSON.stringify([wirePreviewWanted, currentConversationId, selectedPreviewNodeId, wirePreviewRetry]),
    () => {
      if (!wirePreviewWanted) {
        setWirePreviewLoading(false);
        return;
      }
      setWirePreview(null);
      setWirePreviewError(null);
      setWirePreviewLoading(true);
    },
  );
  useEffect(() => {
    wirePreviewAbortRef.current?.abort();
    const requestId = ++wirePreviewRequestRef.current;
    if (!showingCurrentPreview || !currentConversationId || !selectedPreviewNodeId) return undefined;

    const controller = new AbortController();
    wirePreviewAbortRef.current = controller;

    void chatService.getWirePreview(
      currentConversationId,
      selectedPreviewNodeId,
      { signal: controller.signal },
    ).then(result => {
      if (controller.signal.aborted || requestId !== wirePreviewRequestRef.current) return;
      setWirePreview(result);
    }).catch(err => {
      if (controller.signal.aborted || requestId !== wirePreviewRequestRef.current) return;
      setWirePreviewError(err instanceof Error ? err.message : t('chat.preview.loadFailed'));
    }).finally(() => {
      if (controller.signal.aborted || requestId !== wirePreviewRequestRef.current) return;
      setWirePreviewLoading(false);
    });

    return () => controller.abort();
  }, [
    showingCurrentPreview,
    currentConversationId,
    selectedPreviewNodeId,
    wirePreviewRetry,
    t,
  ]);

  // The viewed conversation counts as running when THIS client started or
  // re-attached to the run (isLoading/loadingConversationId/runningConvs) OR
  // when the server says so (sidebar status — kept fresh by lifecycle events,
  // the fallback refresh, and detail fetches). The status fallback keeps the live
  // indicator + Stop button visible for runs this client didn't start or lost
  // track of (page remount, failed re-attach) — previously the button simply
  // vanished for those, leaving no way to stop the run. The backend list route
  // self-heals a stale 'running' (dead process) to 'error', so this can't
  // stick forever.
  // A parked run (awaiting approval / paused in the debugger) has its own UI —
  // the indicator must not sit next to the approval prompt with a spinner.
  // But the run is still alive while parked at an approval prompt, so Stop
  // must stay reachable: that case renders the indicator in its spinner-less
  // awaitingApproval variant instead of vanishing entirely. (paused_debug
  // keeps its own Cancel in the debugger panel.)
  const viewedConversationAwaitingApproval =
    currentConversationSummary?.status === 'awaiting_tool_approval' ||
    !!pendingToolCalls;
  const viewedConversationParked =
    viewedConversationAwaitingApproval ||
    currentConversationSummary?.status === 'paused_debug';
  const viewedConversationRunning =
    !viewedConversationParked &&
    ((isLoading && loadingConversationId === currentConversationId) ||
      (!!currentConversationId && runningConvs.has(currentConversationId)) ||
      currentConversationSummary?.status === 'running');

  // The viewed conversation was stopped by the user or by its workflow/ancestor.
  // Its server status stays 'error' for API compatibility while recovery records
  // classification === 'cancelled'; present it neutrally as "Stopped" rather than
  // a red failure across reloads, Chain Chat navigation, and stopped helpers.
  const viewedConversationStatusSource =
    detailedConversation?.id === currentConversationId
      ? detailedConversation
      : currentConversationSummary;
  const viewedConversationStopped =
    !viewedConversationRunning &&
    !!currentConversationId &&
    (stoppedConversationIds.has(currentConversationId) ||
      isStoppedConversation(viewedConversationStatusSource));
  // Drain the queued messages of the VIEWED conversation once it becomes idle
  // and unblocked (issue #177). FIFO, one run at a time: pop the head and push
  // it through the normal send path. Never drains while a run is in flight,
  // awaiting tool approval, paused in the debugger, ended in error, or was just
  // stopped by the user. `queueDraining` guards against re-entrancy so a single
  // idle window sends exactly one queued message; the next drains after that
  // run's run:done flips runningConvs back off. `queueDraining` is state, so
  // the end of a send is itself a reason to look at the queue again.
  // Sending relies on detailedConversation being the viewed conversation.
  const queueHead = currentConversationId && detailedConversation?.id === currentConversationId
    ? peekMsgQueue(queuedMessages, currentConversationId)
    : undefined;
  const queueDrainable = !queueDraining && !!queueHead && !!currentConversationId && canDrainQueue({
    running: runningConvs.has(currentConversationId),
    pendingApproval: !!pendingToolCalls,
    debugPaused: isDebugPaused,
    hasError: currentConversationSummary?.status === 'error' && !viewedConversationStopped,
    stopped: viewedConversationStopped,
  });
  useTimeout(() => {
    const convId = currentConversationId;
    const send = handleSendMessageRef.current;
    if (!convId || !queueHead || !queueDrainable || !send) return;
    setQueueDraining(true);
    // Non-lossy drain (#221): peek the head first; only remove it from the queue
    // AFTER the send has committed the optimistic bubble. On failure, re-enqueue
    // at the front so the message is retried and never silently dropped.
    const capturedHead = queueHead; // close over the identity
    void (async () => {
      try {
        // Dequeue by id (not position) just before we send, so the pending
        // bubble disappears from the "synthetic" layer and gets promoted to a
        // real optimistic bubble inside handleSendMessage.
        setQueuedMessages(prev => removeQueuedMsg(prev, convId, capturedHead.id));
        await send(capturedHead.content, capturedHead.attachments, {
          fromQueue: true,
          nodeOverride: capturedHead.nodeOverride,
          queuedId: capturedHead.id,
          mcpSkillSelections: capturedHead.mcpSkillSelections,
        });
      } catch {
        // Send failed — put it back at the front so it is the next to drain.
        setQueuedMessages(prev => requeueFrontMsg(prev, convId, capturedHead));
      } finally {
        setQueueDraining(false);
      }
    })();
  }, queueDrainable ? 0 : null, queuedMessages);
  // the latest implementation/closure.
  const sidebarDeleteConversation = useStableCallback(deleteConversation);
  const sidebarBulkDeleteConversations = useStableCallback(bulkDeleteConversations);
  const sidebarStopConversation = useStableCallback(handleStopConversation);
  const sidebarCreateNewConversation = useStableCallback(createNewConversation);
  const sidebarOpenQuickChat = useCallback(() => setQuickChatOpen(true), []);

  // Slash commands in the message box (#1225) call these existing features.
  const slashStartNewConversation = useStableCallback(async () => {
    const personaId = detailedConversation?.personaId ?? currentConversationSummary?.personaId;
    if (personaId) {
      const slot = detailedConversation?.personaBehaviorSlotKey
        ?? currentConversationSummary?.personaBehaviorSlotKey ?? 'primary';
      await createPersonaConversation(personaId, slot);
      return;
    }
    const flowId = detailedConversation?.flowId ?? currentConversationSummary?.flowId ?? undefined;
    // A Quick Chat is set up in its own dialog, like the "Quick" button does.
    if (flowId && isQuickChatFlowId(flowId)) setQuickChatOpen(true);
    else await createNewConversation(flowId);
  });
  const slashForkConversation = useStableCallback(async (): Promise<string | null> => {
    let source = detailedConversation;
    if (!source) return null;
    if (source.transcriptWindow?.truncated) {
      source = await chatService.getConversation(source.id);
      if (currentConversationIdRef.current !== source.id) return null;
    }
    const last = source.messages.at(-1);
    return last ? splitConversationAtMessage(last.id, 'head', source) : null;
  });
  // Bumped by "/goal" so the goal bar reads the chat's goal again at once (#1225).
  const [goalVersion, setGoalVersion] = useState(0);
  const slashGoalChanged = useCallback(() => setGoalVersion(version => version + 1), []);
  // FLUJO starts goal turns itself, so a short one can finish before this page
  // notices it ran: read the chat again whenever the goal moves on.
  const refreshAfterGoalProgress = useStableCallback(() => {
    void fetchConversations(undefined, { silent: true });
    const viewed = currentConversationIdRef.current;
    if (viewed) void fetchDetailedConversation(viewed);
  });
  const slashSendMessage = useStableCallback((text: string) => handleSendMessageRef.current?.(text));
  const slashActions = useMemo(() => ({
    startNewConversation: slashStartNewConversation,
    forkConversation: slashForkConversation,
    goalChanged: slashGoalChanged,
    workflowsChanged: refreshWorkflows,
    sendMessage: slashSendMessage,
  }), [slashStartNewConversation, slashForkConversation, slashGoalChanged, refreshWorkflows, slashSendMessage]);
  const slashPersonaId = detailedConversation?.personaId ?? currentConversationSummary?.personaId;
  const slashFlowId = detailedConversation?.flowId ?? currentConversationSummary?.flowId ?? null;
  const slashContext = useMemo<ChatSlashContext>(() => ({
    conversationId: currentConversationId,
    title: detailedConversation?.title ?? currentConversationSummary?.title,
    flowId: slashFlowId,
    agentName: slashFlowId ? flowNames[slashFlowId] : undefined,
    personaId: slashPersonaId,
    personaName: slashPersonaId ? personaNames[slashPersonaId] : undefined,
    readOnly: Boolean(detailedConversation?.personaArchived || currentConversationSummary?.personaArchived),
    messageCount: detailedConversation?.transcriptWindow?.totalCount ?? detailedConversation?.messages.length ?? 0,
    runState: isLoadingDetails ? 'loading'
      : viewedConversationAwaitingApproval ? 'approval'
        : isDebugPaused || currentConversationSummary?.status === 'paused_debug' ? 'debugger'
          : viewedConversationRunning ? 'running' : 'idle',
    nextNodeLabel: currentNodeId ? availableNodes.find(node => node.id === currentNodeId)?.label : undefined,
    queuedCount: currentConversationId ? getMsgQueue(queuedMessages, currentConversationId).length : 0,
    requireApproval,
    usage: detailedConversation?.usage,
    contextInfo: detailedConversation?.contextInfo,
    ultracode: chatWorkflows.ultracode,
    workflowCommands: chatWorkflows.commands,
  }), [
    availableNodes, currentConversationId, currentConversationSummary, currentNodeId, detailedConversation,
    flowNames, isDebugPaused, isLoadingDetails, personaNames, queuedMessages, requireApproval, slashFlowId,
    slashPersonaId, viewedConversationAwaitingApproval, viewedConversationRunning, chatWorkflows.ultracode, chatWorkflows.commands,
  ]);
  const slashCommands = useChatSlashCommands(slashContext, slashActions);

  const translateQueueHoldReason = (reason: string | null): string | null => {
    switch (reason) {
      case 'Held — you stopped this run. Send again to continue.': return t('chat.page.queueStopped');
      case 'Held — the last run failed. Retry or send again to continue.': return t('chat.page.queueFailed');
      case 'Held — waiting for tool approval.': return t('chat.page.queueApproval');
      case 'Held — paused in the debugger.': return t('chat.page.queueDebugger');
      default: return reason;
    }
  };

  const subflowRecoveryActions = subflowRecoveryOptions ? (
    <Box sx={{ display: 'flex', gap: 0.5, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
      <Button
        color="inherit"
        size="small"
        startIcon={subflowRecoveryScope === 'branch' ? <CircularProgress color="inherit" size={14} /> : <ActionIcon.Retry />}
        disabled={!!subflowRecoveryScope || !subflowRecoveryOptions.canRetryBranch}
        onClick={() => void handleSubflowRecovery('branch')}
      >
        {t('chat.page.recoverBranch')}
      </Button>
      {subflowRecoveryOptions.canRetrySiblings && (
        <Button
          color="inherit"
          size="small"
          startIcon={subflowRecoveryScope === 'siblings' ? <CircularProgress color="inherit" size={14} /> : <AccountTreeOutlinedIcon />}
          disabled={!!subflowRecoveryScope}
          onClick={() => void handleSubflowRecovery('siblings')}
        >
          {t('chat.page.recoverLevel', { count: subflowRecoveryOptions.incompleteSiblingCount })}
        </Button>
      )}
      {subflowRecoveryOptions.canRetryDeepest && subflowRecoveryOptions.deepestFailedCount > 1 && (
        <Button
          color="inherit"
          size="small"
          startIcon={subflowRecoveryScope === 'deepest' ? <CircularProgress color="inherit" size={14} /> : <AccountTreeIcon />}
          disabled={!!subflowRecoveryScope}
          onClick={() => void handleSubflowRecovery('deepest')}
        >
          {t('chat.page.recoverLeaves', { count: subflowRecoveryOptions.deepestFailedCount })}
        </Button>
      )}
    </Box>
  ) : null;

  const sidebarPanelContent = isLoadingHistory ? (
    <Box role="status" aria-live="polite" aria-atomic="true" sx={{ display: 'flex', flexDirection: 'column', gap: 1, justifyContent: 'center', alignItems: 'center', height: '100%', p: 2 }}>
      <CircularProgress size={32} aria-hidden="true" />
      <Typography variant="body2" color="text.secondary">{t('chat.page.loadingConversations')}</Typography>
    </Box>
  ) : historyError ? (
    <Alert severity="error" sx={{ m: 2 }}>{historyError}</Alert>
  ) : (
    <ChatHistory
      conversations={conversationList}
      totalConversations={conversationPagination.total + localOnlyConversationCount}
      hasMoreConversations={conversationPagination.hasMore}
      isLoadingMore={isLoadingMoreHistory}
      onLoadMore={loadMoreConversations}
      onLoadAll={loadAllConversations}
      onPinsChanged={() => { void fetchConversations(undefined, { silent: true }); }}
      flowNames={flowNames}
      personaNames={personaNames}
      currentConversationId={currentConversationId}
      revealRequest={sidebarRevealRequest}
      onSelectConversation={selectSidebarConversation}
      onDeleteConversation={sidebarDeleteConversation}
      onBulkDelete={sidebarBulkDeleteConversations}
      onStopConversation={sidebarStopConversation}
      onNewConversation={sidebarCreateNewConversation}
      onQuickChat={quickChatAllowed ? sidebarOpenQuickChat : undefined}
      onCollapse={toggleSidebarCollapsed}
      collapsed={effectiveSidebarCollapsed}
    />
  );

  return (
    <Box
      data-tutorial-conversation-id={currentConversationId ?? undefined}
      data-tutorial-chat-status={
        viewedConversationRunning
          ? 'running'
          : currentConversationSummary?.status ?? undefined
      }
      sx={{
        display: 'flex',
        height: `calc(
          100dvh
          - var(--app-bar-height)
          - var(--active-subnav-height)
          - var(--global-mcp-dock-top)
          - var(--global-mcp-dock-bottom)
        )`,
        minHeight: 0,
        overflow: 'hidden',
        position: 'relative',
        bgcolor: 'transparent',
      }}
    >
      <Typography component="h1" className="sr-only">{t('chat.title')}</Typography>

      {/* Collapsed state: a slim always-visible affordance to bring the sidebar
          back (so the conversation list is never permanently lost). */}
      {effectiveSidebarCollapsed && !isPhoneLayout && (
        <Box
          sx={{
            width: 40,
            flexShrink: 0,
            borderRight: 1,
            borderColor: 'divider',
            display: 'flex',
            justifyContent: 'center',
            alignItems: 'flex-start',
            pt: 1.4,
            bgcolor: 'var(--surface-glass)',
            backdropFilter: 'blur(18px)',
          }}
        >
          <Tooltip title={t('chat.page.showSidebar')}>
            <IconButton size="small" onClick={toggleSidebarCollapsed} aria-label={t('chat.page.showSidebar')}>
              <ViewSidebarIcon fontSize="small" />
            </IconButton>
          </Tooltip>
        </Box>
      )}

      {/* Compact layouts use a temporary drawer so focus, Escape, backdrop,
          and restoration behavior remain accessible without crushing chat. */}
      {isCompactLayout && (
        <Drawer
          anchor="left"
          open={mobileSidebarOpen}
          onClose={() => setMobileSidebarOpen(false)}
          ModalProps={{ keepMounted: true }}
          slotProps={{ paper: {
            sx: {
              width: 'min(86vw, 340px)',
              maxWidth: 'calc(100vw - 28px)',
              display: 'flex',
              flexDirection: 'column',
              bgcolor: 'var(--surface-glass)',
              backgroundImage: 'none',
              backdropFilter: 'blur(22px) saturate(140%)',
              boxShadow: '24px 0 70px rgba(0,0,0,.45)',
            },
          } }}
        >
          {sidebarPanelContent}
        </Drawer>
      )}

      {/* Desktop conversation history remains resizable and collapsible. */}
      {!isCompactLayout && !sidebarCollapsed && (
        <Box
          sx={{
            width: sidebarWidth,
            flexShrink: 0,
            borderRight: 1,
            borderColor: 'divider',
            display: 'flex',
            flexDirection: 'column',
            bgcolor: 'var(--surface-glass)',
            backdropFilter: 'blur(18px) saturate(135%)',
          }}
        >
          {sidebarPanelContent}
        </Box>
      )}

      {/* Draggable divider: resizes the sidebar. Hidden when collapsed. */}
      {!isCompactLayout && !sidebarCollapsed && (
        <Box
          onPointerDown={startSidebarResize}
          onKeyDown={(event) => {
            if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
            event.preventDefault();
            setSidebarWidth(width => {
              const next = Math.min(560, Math.max(220, width + (event.key === 'ArrowRight' ? 16 : -16)));
              window.localStorage.setItem('flujo-chat-sidebar-width', String(next));
              return next;
            });
          }}
          role="separator"
          tabIndex={0}
          aria-orientation="vertical"
          aria-valuemin={220}
          aria-valuemax={560}
          aria-valuenow={Math.round(sidebarWidth)}
          sx={{
            position: 'relative',
            width: '8px',
            flexShrink: 0,
            cursor: 'col-resize',
            bgcolor: 'transparent',
            transition: 'background-color 120ms',
            '&::after': {
              position: 'absolute',
              top: 0,
              bottom: 0,
              left: '50%',
              width: 1,
              content: '""',
              bgcolor: 'divider',
              transition: 'width 120ms, background-color 120ms',
            },
            '&:hover::after': { width: 2, bgcolor: 'primary.main' },
            '&:focus-visible::after': { width: 3, bgcolor: 'primary.main' },
            touchAction: 'none',
          }}
          aria-label={t('chat.page.resizeSidebar')}
        />
      )}

      {/* Main Content Area (Chat or Chat + Debugger). Flex, not Grid: the
          debugger panel has a user-resizable pixel width (drag the divider). */}
      <Box sx={{ flex: 1, height: '100%', display: 'flex', minWidth: 0, minHeight: 0 }}>
        {/* Chat Area */}
        <Box ref={chatAreaRef} sx={{
          flex: 1,
          minWidth: 0,
          display: 'flex',
          flexDirection: 'column',
          height: '100%',
          position: 'relative',
          boxSizing: 'border-box',
          bgcolor: 'background.paper',
          pl: canvasDockLayout.placement === 'left' && canvasDockLayout.reservedWidth > 0
            ? `min(${canvasDockLayout.reservedWidth}px, calc(100% - 320px))`
            : 0,
          pr: canvasDockLayout.placement === 'right' && canvasDockLayout.reservedWidth > 0
            ? `min(${canvasDockLayout.reservedWidth}px, calc(100% - 320px))`
            : 0,
          pt: canvasDockLayout.placement === 'top' && canvasDockLayout.reservedHeight > 0
            ? `min(${canvasDockLayout.reservedHeight}px, calc(100% - 240px))`
            : 0,
        }}>
          {/* Conversation title header + inline rename (issue #134, item 2).
              Shown once a conversation is selected. Click the pencil (or the
              title) to edit; Enter/blur saves, Escape cancels. */}
          {currentConversationId && (
            <Box
              data-chat-header
              sx={{
                px: { xs: 1, sm: 1.5 },
                py: 0.5,
                minHeight: 42,
                display: 'flex',
                alignItems: 'center',
                flexWrap: 'wrap',
                columnGap: 0.75,
                rowGap: 0.5,
                minWidth: 0,
                borderBottom: 1,
                borderColor: 'divider',
                bgcolor: 'background.paper',
                '& .MuiIconButton-sizeSmall': { width: 28, height: 28 },
              }}
            >
              {isPhoneLayout && (
                <Tooltip title={t('chat.page.showSidebar')}>
                  <IconButton size="small" onClick={toggleSidebarCollapsed} aria-label={t('chat.page.showSidebar')}>
                    <ViewSidebarIcon fontSize="small" />
                  </IconButton>
                </Tooltip>
              )}
              {isEditingTitle ? (
                <TextField
                  data-ask-flujo-chat-title
                  value={titleDraft}
                  onChange={(e) => setTitleDraft(e.target.value)}
                  onBlur={commitEditTitle}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') { e.preventDefault(); commitEditTitle(); }
                    else if (e.key === 'Escape') { setIsEditingTitle(false); }
                  }}
                  size="small"
                  autoFocus
                  fullWidth
                  slotProps={{ htmlInput: { maxLength: 200, 'aria-label': t('chat.page.conversationTitle') } }}
                />
              ) : (
                <>
                  <Typography
                    data-ask-flujo-chat-title
                    variant="subtitle1"
                    noWrap
                    onClick={beginEditTitle}
                    title={detailedConversation?.title || currentConversationSummary?.title || ''}
                    sx={{ flex: '1 1 160px', minWidth: 0, cursor: 'text', fontSize: '0.88rem', fontWeight: 650 }}
                  >
                    {detailedConversation?.title || currentConversationSummary?.title || t('chat.page.untitled')}
                  </Typography>
                  <Tooltip title={t('chat.page.rename')}>
                    <IconButton size="small" onClick={beginEditTitle} aria-label={t('chat.page.rename')}>
                      <ActionIcon.Edit fontSize="small" />
                    </IconButton>
                  </Tooltip>
                  <Tooltip title={t('chat.search.open')} disableInteractive>
                    <IconButton
                      size="small"
                      color={transcriptSearchOpen ? 'primary' : 'default'}
                      aria-label={t('chat.search.open')}
                      aria-expanded={transcriptSearchOpen}
                      onClick={() => {
                        if (transcriptSearchOpen) closeTranscriptSearch();
                        else openTranscriptSearch();
                      }}
                    >
                      <SearchIcon fontSize="small" />
                    </IconButton>
                  </Tooltip>
                  {/* Toggle the Executed-Steps path panel (issue #213). */}
                  <Tooltip title={workflowPanelVisible ? t('chat.page.hideExecuted') : t('chat.page.showExecuted')}>
                    <IconButton
                      size="small"
                      color={workflowPanelVisible ? 'primary' : 'default'}
                      onClick={() => setWorkflowPanelVisible(v => !v)}
                      aria-label={t('chat.page.toggleExecuted')}
                    >
                      <ActionIcon.ShowSteps fontSize="small" />
                    </IconButton>
                  </Tooltip>
                </>
              )}
              {/* Flow / Persona / Model selector - Use summary data. Only shown once a
                  conversation is selected; with no conversation there is nothing to assign
                  a target to. */}
              <Box sx={{ flex: '0 1 auto', minWidth: 0 }}>
                <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5 }}>
                  <ChatTargetSelector
                    onPersonaNamesLoaded={setPersonaNames}
                    selectedFlowId={viewedFlowId}
                    selectedPersonaId={viewedPersonaId}
                    selectedPersonaBehaviorSlotKey={
                      currentConversationSummary?.personaBehaviorSlotKey
                      || viewedConversation?.personaBehaviorSlotKey
                      || null
                    }
                    selectedModelId={viewingQuickChat ? quickChatConfig.config.quickChatModelId ?? null : null}
                    isQuickChat={viewingQuickChat}
                    onSelectFlow={handleFlowSelect}
                    onSelectPersona={handlePersonaSelect}
                    onSelectModel={quickChatAllowed ? handleTargetModelSelect : undefined}
                    disabled={Boolean(
                      isDebugPaused
                      || currentConversationSummary?.personaArchived
                      || viewedConversation?.personaArchived
                      || quickChatRunning
                    )}
                    compact
                    fullScreenPicker={isPhoneLayout}
                  />
                  {/* Keep the FlowBuilder shortcut beside the picker instead
                      of at the far edge of the flexible header row. */}
                  {viewedFlowId && !viewedPersonaId && !viewingQuickChat && (
                    <Tooltip title={t('chat.page.openAgent')}>
                      <IconButton
                        data-tour="chat-open-agent"
                        size="small"
                        color="primary"
                        onClick={() => router.push(`/flows?flow=${encodeURIComponent(viewedFlowId)}`)}
                      >
                        <AccountTreeIcon fontSize="small" />
                      </IconButton>
                    </Tooltip>
                  )}
                </Box>
              </Box>
              {modelTurns.length > 0 && (
                <ModelTurnTimeline
                  turns={modelTurns}
                  selectedId={selectedModelTurnId}
                  followLive={modelTurnFollowLive}
                  unseenCount={unseenModelTurnCount}
                  onSelect={(turn, atEnd) => {
                    if (turn.id === selectedModelTurnId) return;
                    setSelectedModelTurnId(turn.id);
                    setSelectedPreviewNodeId(null);
                    setWirePreview(null);
                    setWirePreviewError(null);
                    setModelTurnSnapshot(null);
                    setModelTurnError(null);
                    setModelTurnFollowLive(atEnd);
                    modelTurnFollowLiveRef.current = atEnd;
                    if (atEnd) setUnseenModelTurnCount(0);
                  }}
                />
              )}
              {wireViewAvailable && (
                <ToggleButtonGroup
                  exclusive
                  size="small"
                  value={transcriptView}
                  onChange={(_event, value: 'chat' | 'wire' | null) => {
                    if (value) setTranscriptView(value);
                  }}
                  aria-label={t('chat.page.transcriptView')}
                  sx={{
                    flexShrink: 0,
                    p: '2px',
                    gap: '2px',
                    borderRadius: 999,
                    bgcolor: 'action.hover',
                    '& .MuiToggleButton-root': {
                      gap: 0.5,
                      minWidth: { xs: 32, sm: 'auto' },
                      px: { xs: 0.75, sm: 1 },
                      py: 0.15,
                      fontSize: '0.75rem',
                      '& .MuiSvgIcon-root': { fontSize: 15 },
                      border: 0,
                      borderRadius: '999px !important',
                      textTransform: 'none',
                      color: 'text.secondary',
                      '&.Mui-selected': {
                        bgcolor: 'background.paper',
                        color: 'primary.main',
                        boxShadow: 1,
                      },
                    },
                  }}
                >
                  <ToggleButton value="chat" aria-label={t('chat.page.chatView')}>
                    <ChatBubbleOutlineRoundedIcon fontSize="small" />
                    <Box component="span" sx={{ display: { xs: 'none', sm: 'inline' } }}>
                      {t('chat.page.chatView')}
                    </Box>
                  </ToggleButton>
                  <ToggleButton value="wire" aria-label={t('chat.page.modelInputView')}>
                    <DataObjectRoundedIcon fontSize="small" />
                    <Box component="span" sx={{ display: { xs: 'none', sm: 'inline' } }}>
                      {t('chat.page.modelInputView')}
                    </Box>
                  </ToggleButton>
                </ToggleButtonGroup>
              )}
              {/* Token totals + context meter (persisted usage; refreshed with the conversation) */}
              <ConversationStats
                usage={detailedConversation?.usage}
                contextInfo={detailedConversation?.contextInfo}
                availableNodes={availableNodes}
                compact={isPhoneLayout}
              />
            </Box>
          )}
          {currentConversationId && (
            <ChatTranscriptSearch
              open={transcriptSearchOpen}
              focusRequestKey={transcriptSearchFocusKey}
              query={transcriptSearchQuery}
              onQueryChange={(nextQuery) => {
                setTranscriptSearchQuery(nextQuery);
                setSelectedSearchBubbleId(null);
              }}
              matchCount={transcriptSearchMatches.length}
              activeMatchOrdinal={activeSearchMatchIndex >= 0 ? activeSearchMatchIndex + 1 : 0}
              isLoadingHistory={
                isLoadingFullTranscript
                || (
                  detailedConversation?.transcriptWindow?.truncated === true
                  && transcriptSearchQuery.trim().length > 0
                )
              }
              onNext={handleNextSearchMatch}
              onPrevious={handlePreviousSearchMatch}
              onClose={closeTranscriptSearch}
            />
          )}

        {/* Chat messages - Use detailed data. The wrapper is position:relative and
            does NOT scroll, so the "jump to latest" FAB stays pinned over the
            visible area while the inner Box (the scroll container) scrolls. */}
        <Box sx={{ flex: 1, minHeight: 0, position: 'relative', display: 'flex', flexDirection: 'column' }}>
        <Box
          {...chatScrollNav.containerProps}
          sx={{
            flex: 1,
            overflow: 'auto',
            px: { xs: 1.25, sm: 2 },
            py: { xs: 1, sm: 1.5 },
            '& > *': {
              width: '100%',
              maxWidth: 1000,
              mx: 'auto',
            },
          }}
        >
          {isLoadingHistory || isLoadingDetails ? (
             <Box role="status" aria-live="polite" aria-atomic="true" sx={{ display: 'flex', flexDirection: 'column', gap: 1, justifyContent: 'center', alignItems: 'center', height: '100%' }}>
               <CircularProgress size={32} aria-hidden="true" />
               <Typography variant="body2" color="text.secondary">{t('chat.page.loadingChat')}</Typography>
             </Box>
          ) : detailsError ? (
             <Alert severity="error" sx={{ m: 2 }}>{detailsError}</Alert>
          ) : detailedConversation ? (
            <>
              {showingWireView ? (
                <Box data-testid="model-input-conversation" sx={{ minHeight: '100%' }}>
                  {showingHistoricalWireView && debuggerModelInputs.length > 1 && (
                    <Box
                      sx={{
                        position: 'sticky',
                        top: 0,
                        zIndex: 2,
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        gap: 0.5,
                        width: 'fit-content',
                        mx: 'auto',
                        mb: 1,
                        px: 0.5,
                        py: 0.25,
                        border: 1,
                        borderColor: 'divider',
                        borderRadius: 999,
                        bgcolor: 'background.paper',
                        boxShadow: 1,
                      }}
                    >
                      <Tooltip title={t('chat.debug.previousModelCall')}>
                        <span>
                          <IconButton
                            size="small"
                            onClick={() => setDebuggerModelCallIndex(Math.max(0, safeDebuggerModelCallIndex - 1))}
                            disabled={safeDebuggerModelCallIndex <= 0}
                            aria-label={t('chat.debug.previousModelCall')}
                          >
                            <ChevronLeftIcon fontSize="small" />
                          </IconButton>
                        </span>
                      </Tooltip>
                      <Typography variant="caption" color="text.secondary">
                        {t('chat.debug.modelCall', {
                          current: safeDebuggerModelCallIndex + 1,
                          total: debuggerModelInputs.length,
                        })}
                      </Typography>
                      <Tooltip title={t('chat.debug.nextModelCall')}>
                        <span>
                          <IconButton
                            size="small"
                            onClick={() => setDebuggerModelCallIndex(Math.min(debuggerModelInputs.length - 1, safeDebuggerModelCallIndex + 1))}
                            disabled={safeDebuggerModelCallIndex >= debuggerModelInputs.length - 1}
                            aria-label={t('chat.debug.nextModelCall')}
                          >
                            <ChevronRightIcon fontSize="small" />
                          </IconButton>
                        </span>
                      </Tooltip>
                    </Box>
                  )}
                  {showingArchivedModelTurn && modelTurnLoading ? (
                    <Box sx={{ display: 'flex', justifyContent: 'center', alignItems: 'center', gap: 1, py: 4 }}>
                      <CircularProgress size={20} />
                      <Typography variant="body2">Loading exact model turn…</Typography>
                    </Box>
                  ) : showingArchivedModelTurn && modelTurnError ? (
                    <Alert
                      severity="error"
                      variant="outlined"
                      sx={{ mx: 'auto', mt: 2, maxWidth: 720 }}
                      action={
                        <Button
                          color="inherit"
                          size="small"
                          onClick={() => {
                            if (selectedModelTurn) {
                              modelTurnDetailCacheRef.current.delete(`${selectedModelTurn.conversationId}:${selectedModelTurn.id}`);
                            }
                            setModelTurnRetry(value => value + 1);
                          }}
                        >
                          Retry
                        </Button>
                      }
                    >
                      {modelTurnError}
                    </Alert>
                  ) : showingArchivedModelTurn && modelTurnSnapshot && selectedModelTurn ? (
                    <ModelTurnInspector
                      snapshot={modelTurnSnapshot}
                      conversationId={selectedModelTurn.conversationId}
                      tab={modelTurnInspectorTab}
                      onTabChange={setModelTurnInspectorTab}
                    />
                  ) : showingHistoricalWireView && selectedDebuggerModelInput ? (
                    <DebuggerConversation
                      modelInput={selectedDebuggerModelInput}
                      source="historical-request"
                      conversationId={`${detailedConversation.id}-${inspectingLiveDebugBoundary
                        ? `boundary-${activeDebugBoundary?.index ?? 'live'}`
                        : `step-${activeDebuggerStepIndex}`}-call-${safeDebuggerModelCallIndex}`}
                    />
                  ) : showingCurrentPreview && wirePreviewLoading ? (
                    <Box sx={{ display: 'flex', justifyContent: 'center', alignItems: 'center', gap: 1, py: 4 }}>
                      <CircularProgress size={20} />
                      <Typography variant="body2">{t('chat.preview.loading')}</Typography>
                    </Box>
                  ) : showingCurrentPreview && wirePreviewError ? (
                    <Alert
                      severity="error"
                      variant="outlined"
                      sx={{ mx: 'auto', mt: 2, maxWidth: 720 }}
                      action={
                        <Button color="inherit" size="small" onClick={() => setWirePreviewRetry(value => value + 1)}>
                          {t('chat.preview.retry')}
                        </Button>
                      }
                    >
                      {wirePreviewError}
                    </Alert>
                  ) : showingCurrentPreview && wirePreview?.status === 'available' && wirePreview.snapshot ? (
                    <DebuggerConversation
                      modelInput={wirePreview.snapshot}
                      source="current-preview"
                      warnings={wirePreview.warnings}
                      conversationId={`${detailedConversation.id}-preview-${wirePreview.nodeId}`}
                    />
                  ) : showingCurrentPreview && wirePreview?.status === 'unavailable' ? (
                    <Alert severity="info" variant="outlined" sx={{ mx: 'auto', mt: 2, maxWidth: 720 }}>
                      {wirePreview.unavailableReason === 'non_process_node'
                        ? t('chat.preview.nonProcess')
                        : wirePreview.unavailableReason === 'missing_node'
                          ? t('chat.preview.missingNode')
                          : wirePreview.unavailableReason === 'missing_history'
                            ? t('chat.preview.missingHistory')
                            : wirePreview.unavailableReason === 'scope_mismatch'
                              ? t('chat.preview.scopeMismatch')
                              : t('chat.preview.unsupportedTransformation')}
                    </Alert>
                  ) : (
                    <Alert severity="info" variant="outlined" sx={{ mx: 'auto', mt: 2, maxWidth: 720 }}>
                      {showingCurrentPreview
                        ? t('chat.preview.selectProcessNode')
                        : t('chat.debug.noModelCall')}
                    </Alert>
                  )}
                </Box>
              ) : showingArchivedChat ? (
                <Box data-testid="model-turn-chat" sx={{ minHeight: '100%' }}>
                  {modelTurnLoading ? (
                    <Box sx={{ display: 'flex', justifyContent: 'center', alignItems: 'center', gap: 1, py: 4 }}>
                      <CircularProgress size={20} />
                      <Typography variant="body2">Loading historical chat…</Typography>
                    </Box>
                  ) : modelTurnError ? (
                    <Alert
                      severity="error"
                      variant="outlined"
                      sx={{ mx: 'auto', mt: 2, maxWidth: 720 }}
                      action={
                        <Button
                          color="inherit"
                          size="small"
                          onClick={() => {
                            if (selectedModelTurn) {
                              modelTurnDetailCacheRef.current.delete(`${selectedModelTurn.conversationId}:${selectedModelTurn.id}`);
                            }
                            setModelTurnRetry(value => value + 1);
                          }}
                        >
                          Retry
                        </Button>
                      }
                    >
                      {modelTurnError}
                    </Alert>
                  ) : modelTurnSnapshot ? (
                    isModelTurnInspection(modelTurnSnapshot) && selectedModelTurn ? (
                      <ArchivedModelTurnChat key={modelTurnSnapshot.entry.id} snapshot={modelTurnSnapshot} conversationId={selectedModelTurn.conversationId} />
                    ) : selectedModelTurnChatMessages.length > 0 ? (
                      <ChatMessages
                        messages={selectedModelTurnChatMessages}
                        availableNodes={availableNodes}
                        conversationId={detailedConversation.id}
                        onToggleDisabled={() => undefined}
                        onSplitConversation={() => undefined}
                      />
                    ) : (
                      <Typography variant="body2" color="text.secondary" sx={{ p: 1 }}>
                        No chat messages were present at this model turn.
                      </Typography>
                    )
                  ) : null}
                </Box>
              ) : (
                <>
              <Box data-tour="chat-messages">
              <ChatMessages
                messages={detailedConversation.messages} // Pass messages from detailed state
                capturedResourcesByToolCall={capturedResourcesByToolCall}
                pendingToolCalls={pendingToolCalls}
                pendingElicitation={pendingElicitation}
                availableNodes={availableNodes} // Memoized nodes for the attribution pill
                conversationId={detailedConversation.id} // Resets the render window on switch
                scrollContainerRef={chatScrollNav.scrollRef}
                hasEarlierMessages={detailedConversation.transcriptWindow?.truncated === true}
                isLoadingEarlierMessages={isLoadingFullTranscript}
                onLoadEarlierMessages={loadEarlierTranscriptChunk}
                anchorRequestKey={searchJumpRequestKey}
                pinToTailKey={windowPinToTailKey}
                pinToHeadKey={windowPinToHeadKey}
                editingMessageId={editingMessage?.messageId ?? null} // Bubble being edited (in the input)
                onToggleDisabled={toggleMessageDisabled}
                onSplitConversation={(messageId) => {
                  if (detailedConversation.transcriptWindow?.truncated) {
                    void ensureFullTranscriptLoaded().then((full) => {
                      if (full) splitConversationAtMessage(messageId, 'head', full);
                    });
                  } else {
                    splitConversationAtMessage(messageId);
                  }
                }}
                onSplitConversationFromHere={(messageId) => {
                  if (detailedConversation.transcriptWindow?.truncated) {
                    void ensureFullTranscriptLoaded().then((full) => {
                      if (full) splitConversationAtMessage(messageId, 'tail', full);
                    });
                  } else {
                    splitConversationFromMessage(messageId);
                  }
                }}
                onRevertToHere={() => fetchDetailedConversation(detailedConversation.id)}
                onBeginEditMessage={beginEditMessage} // "Edit" opens the input editor
                onApproveToolCall={handleApproveToolCall}
                onRejectToolCall={handleRejectToolCall}
                onAnswerHumanStep={handleAnswerHumanStep}
                onCancelToolCall={handleCancelToolCall}
                onSubmitElicitation={handleSubmitElicitation}
                onDoneElicitation={handleDoneElicitation}
                onDeclineElicitation={handleDeclineElicitation}
                onCancelElicitation={handleCancelElicitation}
                pendingQuestion={pendingQuestion}
                onAnswerQuestion={handleAnswerQuestion}
                onDeclineQuestion={handleDeclineQuestion}
                onAppMessage={handleAppMessage}
                onUpdateModelContext={handleAppModelContext}
                onRegisterAppTeardown={handleRegisterInlineTeardown}
                onOpenInCanvas={handleOpenInCanvas}
                autoOpenMcpApps={autoOpenMcpApps}
                autoOpenMcpAppResultIds={autoOpenMcpAppResultIds}
                dismissedMcpAppKeys={dismissedMcpAppKeys}
                autoOpenSuppressed={autoOpenMcpAppsSuppressed}
                onMcpAppManualOpen={handleMcpAppManualOpen}
                anchorMessageId={effectiveAnchorMessageId} // #374 / #1861: active search match or `?message=<id>` target
                queuedMessages={getMsgQueue(queuedMessages, detailedConversation.id)}
                queueHoldReason={translateQueueHoldReason(drainHoldReason({
                  running: runningConvs.has(detailedConversation.id),
                  pendingApproval: !!pendingToolCalls,
                  debugPaused: isDebugPaused,
                  hasError: currentConversationSummary?.status === 'error' && !viewedConversationStopped,
                  stopped: viewedConversationStopped,
                }))}
              />
              </Box>

              {/* Completion banner: shown once the run has reached a Finish node
                  (status 'completed'). Driven by the same status the sidebar dot
                  uses. Hidden while a run is active or paused for debug so it
                  never competes with the live indicator / debugger. Also hidden
                  for an empty conversation (nothing ran, nothing "completed"). */}
              {!isLoading && !isDebugPaused && detailedConversation.messages.length > 0 && currentConversationSummary?.status === 'completed' && (
                <Box sx={{ display: 'flex', justifyContent: 'center', my: 2 }}>
                  <Alert
                    icon={<CheckCircleIcon fontSize="inherit" />}
                    severity="success"
                    variant="filled"
                    sx={{ borderRadius: 2, py: 0.5 }}
                  >
                    {t('chat.page.completed')}
                  </Alert>
                </Box>
              )}

              {/* Stopped banner: the user pressed Stop. The run ends server-side
                  as an error (cancellation), but that is not a failure to the
                  user, so present it neutrally with a Retry (re-runs from the
                  last node). Only for this session's Stop (see
                  viewedConversationStopped). */}
              {!isLoading && !isDebugPaused && viewedConversationStopped && (
                <Box sx={{ display: 'flex', justifyContent: 'center', my: 2 }}>
                  <Alert
                    icon={<ActionIcon.Stop fontSize="inherit" />}
                    severity="info"
                    variant="outlined"
                    sx={{ borderRadius: 2, py: 0.5, alignItems: 'center' }}
                    action={subflowRecoveryActions ?? (
                      <Button
                        color="inherit"
                        size="small"
                        startIcon={<ActionIcon.Resume />}
                        onClick={() => sendToChatCompletions(detailedConversation)}
                      >
                        {t('chat.page.resume')}
                      </Button>
                    )}
                  >
                    {t('chat.page.stopped')}
                  </Alert>
                </Box>
              )}

              {/* Durable recovery status (issue #355). Unknown tool effects are
                  never presented as a safe node retry; the conservative action
                  remains the existing restart-from-turn-entry path. */}
              {!isLoading && !isDebugPaused && !viewedConversationStopped && detailedConversation?.recovery &&
                (detailedConversation.recovery.classification === 'interrupted' || detailedConversation.recovery.manualActionRequired) && (
                <Box sx={{ display: 'flex', justifyContent: 'center', my: 2 }}>
                  <Alert
                    icon={<ErrorOutlineIcon fontSize="inherit" />}
                    severity="warning"
                    variant="filled"
                    sx={{ borderRadius: 2, py: 0.5, alignItems: 'center', maxWidth: 760 }}
                    action={
                      <Button
                        color="inherit"
                        size="small"
                        startIcon={<ActionIcon.Retry />}
                        onClick={() => sendToChatCompletions(detailedConversation)}
                      >
                        {t('chat.page.restartTurn')}
                      </Button>
                    }
                  >
                    <Typography variant="body2" sx={{ fontWeight: 600 }}>
                      {(() => {
                        const stoppedAt = detailedConversation.recovery.currentCheckpoint?.nodeId;
                        const step = availableNodes.find(node => node.id === stoppedAt && node.label !== node.id);
                        return step ? t('chat.page.recoveryAtStep', { step: step.label }) : t('chat.page.recovery');
                      })()}
                    </Typography>
                    {detailedConversation.recovery.sideEffectWarning && (
                      <Typography variant="caption" component="div">
                        {detailedConversation.recovery.sideEffectWarning}
                      </Typography>
                    )}
                  </Alert>
                </Box>
              )}

              {/* Error banner: the run ended in an error state. Guarded by !error
                  so it doesn't duplicate the transient error Alert shown right
                  after a live failure; this one persists across reloads. Not shown
                  for a user Stop (viewedConversationStopped owns that case). */}
              {!isLoading && !isDebugPaused && !error && !viewedConversationStopped &&
                detailedConversation?.recovery?.classification !== 'interrupted' &&
                !detailedConversation?.recovery?.manualActionRequired &&
                currentConversationSummary?.status === 'error' && (
                <Box sx={{ display: 'flex', justifyContent: 'center', my: 2 }}>
                  <Alert
                    icon={<ErrorOutlineIcon fontSize="inherit" />}
                    severity="error"
                    variant="filled"
                    sx={{ borderRadius: 2, py: 0.5, alignItems: 'center' }}
                    action={subflowRecoveryActions ?? (
                      <Button
                        color="inherit"
                        size="small"
                        startIcon={<ActionIcon.Retry />}
                        onClick={() => {
                          // Re-run the flow with the conversation as-is; the
                          // backend resumes from the last message's node.
                          sendToChatCompletions(detailedConversation);
                        }}
                      >
                        {t('chat.page.retry')}
                      </Button>
                    )}
                  >
                    <ChatErrorDetails
                      error={detailedConversation?.lastError ?? errorInfo}
                      fallbackMessage={t('chat.page.endedError')}
                    />
                  </Alert>
                </Box>
              )}

              {sdkStatus?.conversationId === currentConversationId && (viewedConversationRunning || viewedConversationAwaitingApproval) && (
                <ModelStatusLine status={sdkStatus} />
              )}
              {/* Live execution indicator (progress, active node, tokens, stop).
                  Shown whenever the VIEWED conversation is running — including
                  runs this client didn't start (see viewedConversationRunning) —
                  but never for background runs in other conversations, and never
                  while the debugger owns the pause UI. Owns its own 1s tick so
                  the rest of the tree doesn't re-render. */}
              {/* Todo dock (issue #259): a live checklist maintained by the
                  model's `todo` tool. Shown while the viewed conversation is
                  running and has any tasks. */}
              {viewedConversationRunning && currentTodos.length > 0 && (
                <TodoDock todos={currentTodos} />
              )}

              {viewedConversationRunning && !isDebugPaused && !isPhoneLayout && (
                <LiveRunIndicator
                  liveStats={liveStats}
                  lanes={liveLanes}
                  onOpenLane={setCurrentConversationId}
                  onStop={handleCancelRequest}
                  stopDisabled={!currentConversationId}
                  // #400: only the conversation on screen may paint a countdown.
                  retryWait={retryWait && retryWait.conversationId === currentConversationId ? retryWait : null}
                />
              )}

              {/* Parked at a tool-approval prompt: the run is still alive (and
                  for agentic adapters, blocked mid-request), so keep Stop
                  reachable next to the Approve/Reject prompt — spinner-less so
                  it doesn't suggest activity while waiting on the user. */}
              {!viewedConversationRunning && viewedConversationAwaitingApproval && !isDebugPaused && !isPhoneLayout && (
                <LiveRunIndicator
                  liveStats={liveStats}
                  lanes={liveLanes}
                  onOpenLane={setCurrentConversationId}
                  awaitingApproval
                  onStop={handleCancelRequest}
                  stopDisabled={!currentConversationId}
                />
              )}

              {/* Error Display */}
              {error && (
                <Alert
                  key={error === pendingInputErrorKey ? pendingInputErrorRevision : undefined}
                  severity="error"
                  aria-atomic="true"
                  sx={{ mt: 2 }}
                  action={error !== pendingInputErrorKey && (
                    <Button
                      color="inherit"
                      size="small"
                      startIcon={<ActionIcon.Retry />}
                      onClick={() => {
                        if (detailedConversation) { // Retry requires detailed conversation
                          sendToChatCompletions(detailedConversation);
                        }
                      }}
                    >
                      {t('chat.page.retry')}
                    </Button>
                  )}
                >
                  <ChatErrorDetails error={errorInfo} fallbackMessage={error === pendingInputErrorKey ? t(pendingInputErrorKey) : error} compact />
                </Alert>
              )}
                </>
              )}
            </>
          ) : isPhoneLayout ? (
            <Box
              sx={{
                minHeight: '100%',
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                justifyContent: 'center',
                gap: 1.5,
                px: 2,
                textAlign: 'center',
              }}
            >
              <Typography variant="body1" color="text.secondary">
                {conversationList.length > 0
                  ? t('chat.page.selectOrCreate')
                  : t('chat.page.createToStart')}
              </Typography>
              {quickChatAllowed && (
                <Button
                  variant="contained"
                  size="large"
                  startIcon={<BoltIcon />}
                  onClick={sidebarOpenQuickChat}
                  sx={{ minHeight: 48, borderRadius: 999, px: 2.5 }}
                >
                  {t('chat.page.quickChat')}
                </Button>
              )}
              {flows.length > 0 && (
                <Button
                  variant="contained"
                  size="large"
                  startIcon={<AddCommentOutlinedIcon />}
                  onClick={(event) => {
                    if (!isRepeatClick(event)) void createNewConversation();
                  }}
                  sx={{ minHeight: 48, borderRadius: 999, px: 2.5 }}
                >
                  {t('chat.page.newTitle')}
                </Button>
              )}
              <ChatTargetSelector
                onPersonaNamesLoaded={setPersonaNames}
                selectedFlowId={null}
                onSelectFlow={(flowId) => void createNewConversation(flowId)}
                onSelectPersona={(personaId, behaviorSlotKey) => (
                  void createPersonaConversation(personaId, behaviorSlotKey)
                )}
                onSelectModel={quickChatAllowed ? handleTargetModelSelect : undefined}
                compact
                fullScreenPicker
              />
              {conversationList.length > 0 && (
                <Button
                  variant="text"
                  startIcon={<ViewSidebarIcon />}
                  onClick={toggleSidebarCollapsed}
                >
                  {t('chat.page.showSidebar')}
                </Button>
              )}
            </Box>
          ) : (
            // Message when no conversation is selected or loaded
            <Box sx={{ mt: 4, display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 1.5 }}>
              <Typography variant="body1" color="textSecondary" align="center">
                {conversationList.length > 0
                  ? t('chat.page.selectOrCreate')
                  : t('chat.page.createToStart')}
              </Typography>
              {quickChatAllowed && (
                <Button variant="contained" startIcon={<BoltIcon />} onClick={sidebarOpenQuickChat} sx={{ borderRadius: 999, px: 2.5 }}>
                  {t('chat.page.quickChat')}
                </Button>
              )}
              <ChatTargetSelector
                onPersonaNamesLoaded={setPersonaNames}
                selectedFlowId={null}
                onSelectFlow={(flowId) => void createNewConversation(flowId)}
                onSelectPersona={(personaId, behaviorSlotKey) => (
                  void createPersonaConversation(personaId, behaviorSlotKey)
                )}
                onSelectModel={quickChatAllowed ? handleTargetModelSelect : undefined}
                compact
              />
            </Box>
          )}
        </Box>
        <ScrollNavCluster
          show={chatScrollNav.show}
          actions={chatScrollNav.actions}
          disabled={chatScrollNav.disabled}
          onAction={chatScrollNav.onAction}
          positionMode="absolute"
          labels={{
            top: t('chat.page.scrollTop'),
            up: t('chat.page.scrollLastMessage'),
            bottom: t('chat.page.scrollLatest'),
          }}
          sx={{ bottom: 16, right: 24, zIndex: 2 }}
        />
        </Box>

        {/* #216: docked, tabbed MCP Apps canvas surface. Pinned above the input,
            hidden entirely when no app is docked. Hosts are mounted once and
            shown/hidden via CSS (never reparented). */}
        {currentConversationId && <DevCanvasDock
          key={currentConversationId}
          conversationId={currentConversationId}
          entries={canvasStateOwnerId === currentConversationId
            ? canvasEntries(canvasState)
            : []}
          activeKey={canvasState.activeKey}
          onSelectTab={handleSelectCanvasTab}
          onCloseTab={handleCloseCanvasTab}
          onAppMessage={handleAppMessage}
          onUpdateModelContext={handleAppModelContext}
          onRegisterTeardown={handleRegisterCanvasTeardown}
          onLayoutChange={handleCanvasLayoutChange}
          onCollapseChange={handleCanvasCollapseChange}
          onCloseAll={handleCloseAllCanvas}
        />}

        {/* On phones the live run becomes an opaque dock instead of a block in
            the scrolling transcript, so messages never show through it. */}
        {isPhoneLayout && viewedConversationRunning && !isDebugPaused && (
          <LiveRunIndicator
            compact
            liveStats={liveStats}
            lanes={liveLanes}
            onOpenLane={setCurrentConversationId}
            onStop={handleCancelRequest}
            stopDisabled={!currentConversationId}
            // #400: only the conversation on screen may paint a countdown.
            retryWait={retryWait && retryWait.conversationId === currentConversationId ? retryWait : null}
          />
        )}
        {isPhoneLayout && !viewedConversationRunning && viewedConversationAwaitingApproval && !isDebugPaused && (
          <LiveRunIndicator
            compact
            liveStats={liveStats}
            lanes={liveLanes}
            onOpenLane={setCurrentConversationId}
            awaitingApproval
            onStop={handleCancelRequest}
            stopDisabled={!currentConversationId}
          />
        )}

        {/* Chat input */}
        {(!isPhoneLayout || !!currentConversationId) && <Box
          sx={{
            p: 0,
            flexShrink: 0,
            borderTop: 1,
            borderColor: 'divider',
            background: 'linear-gradient(to top, var(--background) 35%, transparent)',
          }}
        >
          {/* Queued messages (issue #177): follow-ups submitted while a run is in
              flight. Shown as removable chips; auto-sent one at a time once the
              conversation is idle. */}
          {currentConversationId && getMsgQueue(queuedMessages, currentConversationId).length > 0 && (
            <Box
              data-testid="queued-messages"
              sx={{ mb: 1, display: 'flex', flexWrap: 'wrap', gap: 1, alignItems: 'center' }}
            >
              <Typography variant="caption" color="text.secondary" sx={{ display: 'flex', alignItems: 'center', gap: 0.5 }}>
                <ScheduleIcon fontSize="inherit" /> {t('chat.page.queued')}
              </Typography>
              {getMsgQueue(queuedMessages, currentConversationId).map((q) => (
                <Chip
                  key={q.id}
                  size="small"
                  variant="outlined"
                  label={q.content.trim().slice(0, 40) || (q.attachments.length ? tp('chat.messages.attachment', q.attachments.length) : t('chat.page.queuedMessage'))}
                  onDelete={() => setQueuedMessages(prev => removeQueuedMsg(prev, currentConversationId, q.id))}
                />
              ))}
            </Box>
          )}

          {currentConversationId && !slashPersonaId && (
            <ChatGoalBar
              conversationId={currentConversationId}
              refreshKey={`${currentConversationSummary?.status ?? ''}|${viewedConversationRunning}|${goalVersion}`}
              onProgress={refreshAfterGoalProgress}
            />
          )}

          {currentConversationId && !slashPersonaId && (
            <WorkflowDock
              conversationId={currentConversationId}
              version={chatWorkflows.version}
              onOpenConversation={setCurrentConversationId}
              onProgress={refreshAfterGoalProgress}
            />
          )}

          {currentConversationId && !slashPersonaId && (
            <UltrateamCard
              conversationId={currentConversationId}
              refreshKey={`${currentConversationSummary?.status ?? ''}|${viewedConversationRunning}|${detailedConversation?.messages.length ?? 0}`}
              onProgress={refreshAfterGoalProgress}
            />
          )}

          {currentConversationId && (
            <ApprovedMcpSkillsContext
              conversationId={currentConversationId}
              skills={loadedMcpSkills}
              selectedKeys={selectedMcpSkillKeys}
              onSelectionChange={setSelectedMcpSkillKeys}
            />
          )}

          <ChatInput
            resizable
            resizeContainerRef={chatAreaRef}
            onSendMessage={handleSendMessage}
            // Keep the input enabled while a run is in flight so the user can type and
            // QUEUE follow-up messages (issue #177); still disabled for load, missing
            // target, a pending tool approval, or a debugger pause.
            disabled={conversationUnavailable || !!pendingToolCalls || isDebugPaused}
            requireApproval={requireApproval}
            onRequireApprovalChange={handleRequireApprovalChange}
            // The box stays usable while a card waits: a change applies to the
            // next batch and never releases a call already on the card (#1284).
            approvalSettingDisabled={conversationUnavailable}
            // ONE Debugger control (issue: two overlapping controls). The old
            // "run in debugger" checkbox + the live indicator's "attach
            // debugger" floater are now this single toggle: it opens the panel
            // immediately and either arms the next run or attaches to the one
            // already in flight.
            debuggerOpen={debuggerOpen}
            onToggleDebugger={handleToggleDebugger}
            // Node picker: shows where the next message resumes; a manual pick
            // overrides it for one send (null = back to automatic).
            availableNodes={availableNodes}
            flow={currentFlow}
            currentNodeId={currentNodeId}
            nodeOverrideActive={!!nodeOverride}
            onSelectNode={setNodeOverride}
            // Message editing happens here in the input, not inline in the bubble.
            editing={editingMessage}
            onEditingContentChange={handleEditingContentChange}
            onEditingNodeChange={handleEditingNodeChange}
            onSaveEdit={handleSaveEditingMessage}
            onCancelEdit={handleCancelEditingMessage}
            // Per-chat working folder: project, branch and worktree.
            projectControl={<ChatProjectChip conversationId={currentConversationId} />}
            modelControl={viewingQuickChat && quickChatAllowed ? (
              <QuickChatModelControls
                modelId={quickChatConfig.config.quickChatModelId ?? null}
                overrides={quickChatConfig.config.modelOverrides}
                onChangeModel={(quickChatModelId) => quickChatConfig.change({ quickChatModelId })}
                onChangeOverrides={(modelOverrides) => quickChatConfig.change({ modelOverrides })}
                disabled={conversationUnavailable || isDebugPaused || quickChatRunning}
                disabledReason={quickChatRunning ? t('chat.input.modelBusy') : undefined}
                large={isPhoneLayout}
                fullScreenPicker={isPhoneLayout}
              />
            ) : undefined}
            modelControlActive={viewingQuickChat && Boolean(quickChatConfig.config.modelOverrides)}
            slashCommands={slashCommands}
            slashNoticeKey={currentConversationId}
          />
        </Box>}
        </Box> {/* End Chat Area */}

        {/* Executed-Steps panel (issue #213): a hideable, resizable side panel
            that renders the current conversation's flow and highlights the
            executed path. Independent of the debugger — works for normal,
            non-debug chats. While the debugger (which draws the same flow) is
            open it steps aside, so the chat keeps room to type (#577). */}
        {workflowPanelVisible && currentConversationId && !isCompactLayout && !debugPanelOpen && (
          <>
            {/* Draggable divider: resizes the executed-steps panel. */}
            <Box
              onPointerDown={startWorkflowResize}
              onKeyDown={(event) => {
                if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
                event.preventDefault();
                setWorkflowPanelWidth(width => {
                  const max = Math.max(240, Math.round(window.innerWidth * 0.7));
                  const next = Math.min(max, Math.max(240, width + (event.key === 'ArrowRight' ? -16 : 16)));
                  window.localStorage.setItem('flujo-workflow-panel-width', String(next));
                  return next;
                });
              }}
              role="separator"
              tabIndex={0}
              aria-orientation="vertical"
              aria-valuemin={240}
              aria-valuemax={Math.max(240, Math.round((typeof window === 'undefined' ? 1440 : window.innerWidth) * 0.7))}
              aria-valuenow={Math.min(
                Math.max(240, Math.round((typeof window === 'undefined' ? 1440 : window.innerWidth) * 0.7)),
                Math.round(workflowPanelWidth),
              )}
              sx={{
                width: '6px',
                flexShrink: 0,
                display: { xs: 'none', lg: 'block' },
                cursor: 'col-resize',
                bgcolor: 'divider',
                transition: 'background-color 120ms',
                '&:hover': { bgcolor: 'primary.main' },
                '&:focus-visible': { bgcolor: 'primary.main' },
                touchAction: 'none',
              }}
              aria-label={t('chat.page.resizeExecuted')}
            />
            <Box
              sx={{
                width: { xs: '100%', lg: `${workflowPanelWidth}px` },
                minWidth: { xs: 0, lg: 240 },
                maxWidth: { xs: 'none', lg: '70vw' },
                flexShrink: 0,
                display: 'flex',
                flexDirection: 'column',
                height: '100%',
                position: { xs: 'absolute', lg: 'static' },
                inset: { xs: 0, lg: 'auto' },
                zIndex: { xs: 36, lg: 'auto' },
                bgcolor: 'background.default',
              }}
            >
              <ExecutedFlowPanel
                flowId={detailedConversation?.flowId || currentConversationSummary?.flowId || null}
                flowSnapshot={debugState?.flowSnapshot ?? null}
                executedNodeIds={executedNodeIds}
                liveActivity={liveActivity}
                selectedNodeId={selectedPreviewNodeId}
                onSelectNode={(nodeId) => {
                  setSelectedPreviewNodeId(nodeId);
                  setSelectedModelTurnId(null);
                  setModelTurnSnapshot(null);
                  setModelTurnFollowLive(false);
                  modelTurnFollowLiveRef.current = false;
                  setWirePreview(null);
                  setWirePreviewError(null);
                }}
                onClose={() => setWorkflowPanelVisible(false)}
              />
            </Box>
          </>
        )}

        {/* Debugger Area (open for the whole debug session, not only when paused).
            Docked side-panel layout — shown unless the user expanded it into the
            full-screen modal (issue #162). */}
        {debugPanelOpen && currentConversationId && !isCompactLayout && !debuggerFullScreen && (
          <>
            {/* Draggable divider: resizes the debugger panel. */}
            <Box
              onPointerDown={startDebuggerResize}
              onKeyDown={(event) => {
                if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
                event.preventDefault();
                setDebuggerWidth(width => {
                  const max = Math.max(360, Math.round(window.innerWidth * 0.85));
                  const current = width || Math.round(window.innerWidth * 0.5);
                  const next = Math.min(max, Math.max(360, current + (event.key === 'ArrowRight' ? -16 : 16)));
                  window.localStorage.setItem('flujo-debugger-width', String(next));
                  return next;
                });
              }}
              role="separator"
              tabIndex={0}
              aria-orientation="vertical"
              aria-valuemin={360}
              aria-valuemax={Math.max(360, Math.round((typeof window === 'undefined' ? 1440 : window.innerWidth) * 0.85))}
              aria-valuenow={Math.min(
                Math.max(360, Math.round((typeof window === 'undefined' ? 1440 : window.innerWidth) * 0.85)),
                Math.round(debuggerWidth || (typeof window === 'undefined' ? 720 : window.innerWidth * 0.5)),
              )}
              sx={{
                width: '6px',
                flexShrink: 0,
                display: { xs: 'none', lg: 'block' },
                cursor: 'col-resize',
                bgcolor: 'divider',
                transition: 'background-color 120ms',
                '&:hover': { bgcolor: 'primary.main' },
                '&:focus-visible': { bgcolor: 'primary.main' },
                touchAction: 'none',
              }}
              aria-label={t('chat.page.resizeDebugger')}
            />
            <Box
              sx={{
                width: { xs: '100%', lg: debuggerWidth ? `${debuggerWidth}px` : '50%' },
                minWidth: { xs: 0, lg: 360 },
                maxWidth: { xs: 'none', lg: '85vw' },
                flexShrink: 0,
                display: 'flex',
                flexDirection: 'column',
                height: '100%',
                position: { xs: 'absolute', lg: 'static' },
                inset: { xs: 0, lg: 'auto' },
                zIndex: { xs: 40, lg: 'auto' },
                bgcolor: 'background.default',
              }}
            >
              {debugState ? (
                <DebuggerCanvas
                  debugState={debugState}
                  conversationId={currentConversationId}
                  liveActivity={liveActivity}
                  executionEvents={debuggerEvents}
                  onStepSelectionChange={handleDebuggerStepSelectionChange}
                  onStep={handleDebugStep}
                  onStepOver={handleStepOver}
                  onContinue={handleDebugContinue}
                  onCancel={handleCancelRequest}
                  isLoading={isLoading}
                  stepPending={!!stepRequestConversationId && stepRequestConversationId === currentConversationId}
                  breakpoints={breakpoints}
                  onToggleBreakpoint={handleToggleBreakpoint}
                  onSetBreakpoints={handleSetBreakpoints}
                  onClose={handleDebugClose}
                  isExpanded={debuggerExpanded}
                  onToggleExpand={() => setDebuggerExpanded(v => !v)}
                />
              ) : (
                <DebuggerPendingPanel
                  mode={debugPendingMode}
                  onClose={handleDebugClose}
                  isExpanded={debuggerExpanded}
                  onToggleExpand={() => setDebuggerExpanded(v => !v)}
                />
              )}
            </Box>
          </>
        )}
      </Box> {/* End Main Content */}

      {workflowPanelVisible && currentConversationId && isCompactLayout && !debugPanelOpen && (
        <Dialog
          fullScreen
          open
          onClose={() => setWorkflowPanelVisible(false)}
          aria-label={t('chat.page.executedDialog')}
        >
          <Box sx={{ height: '100%', display: 'flex', flexDirection: 'column', bgcolor: 'background.default' }}>
            <ExecutedFlowPanel
              flowId={detailedConversation?.flowId || currentConversationSummary?.flowId || null}
              flowSnapshot={debugState?.flowSnapshot ?? null}
              executedNodeIds={executedNodeIds}
              liveActivity={liveActivity}
              selectedNodeId={selectedPreviewNodeId}
              onSelectNode={(nodeId) => {
                setSelectedPreviewNodeId(nodeId);
                setSelectedModelTurnId(null);
                setModelTurnSnapshot(null);
                setModelTurnFollowLive(false);
                modelTurnFollowLiveRef.current = false;
                setWirePreview(null);
                setWirePreviewError(null);
              }}
              onClose={() => setWorkflowPanelVisible(false)}
            />
          </Box>
        </Dialog>
      )}

      {/* Debugger full-screen modal (issue #162): the same DebuggerCanvas, given
          the whole viewport so the execution tracker and detail inspector have
          room. Toggled by the expand button in the debugger
          header; the debug session/state is untouched. */}
      {debugPanelOpen && currentConversationId && debuggerFullScreen && (
        <Dialog
          fullScreen
          open
          onClose={() => {
            if (isCompactLayout) handleDebugClose();
            else setDebuggerExpanded(false);
          }}
          aria-label={t('chat.page.debuggerDialog')}
        >
          <Box sx={{ height: '100%', display: 'flex', flexDirection: 'column' }}>
            {debugState ? (
              <DebuggerCanvas
                debugState={debugState}
                conversationId={currentConversationId}
                liveActivity={liveActivity}
                executionEvents={debuggerEvents}
                onStepSelectionChange={handleDebuggerStepSelectionChange}
                onStep={handleDebugStep}
                onStepOver={handleStepOver}
                onContinue={handleDebugContinue}
                onCancel={handleCancelRequest}
                isLoading={isLoading}
                stepPending={!!stepRequestConversationId && stepRequestConversationId === currentConversationId}
                breakpoints={breakpoints}
                onToggleBreakpoint={handleToggleBreakpoint}
                onSetBreakpoints={handleSetBreakpoints}
                onClose={handleDebugClose}
                isExpanded={debuggerExpanded || isCompactLayout}
                onToggleExpand={() => {
                  if (isCompactLayout) handleDebugClose();
                  else setDebuggerExpanded(v => !v);
                }}
              />
            ) : (
              <DebuggerPendingPanel
                mode={debugPendingMode}
                onClose={handleDebugClose}
                isExpanded={debuggerExpanded || isCompactLayout}
                onToggleExpand={() => {
                  if (isCompactLayout) handleDebugClose();
                  else setDebuggerExpanded(v => !v);
                }}
              />
            )}
          </Box>
        </Dialog>
      )}

      {/* Flow-switch confirmation: switching an already-executed conversation
          to another flow restarts execution on that flow's Start node. Cancel
          keeps the current flow (the selector is controlled, so no revert is
          needed — we simply never apply the change). */}
      <Dialog open={!!pendingFlowSwitch} onClose={() => setPendingFlowSwitch(null)}>
        <DialogTitle>{t('chat.page.switchTitle')}</DialogTitle>
        <DialogContent>
          <DialogContentText>
            {t('chat.page.switchHelp', {
              agent: flows.find(f => f.id === pendingFlowSwitch)?.name || t('chat.page.selectedAgent'),
            })}
          </DialogContentText>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setPendingFlowSwitch(null)}>{t('chat.page.cancel')}</Button>
          <Button
            variant="contained"
            onClick={() => {
              const flowId = pendingFlowSwitch;
              setPendingFlowSwitch(null);
              if (flowId) applyFlowSelect(flowId);
            }}
          >
            {t('chat.page.switch')}
          </Button>
        </DialogActions>
      </Dialog>

      {/* Quick Chat setup (issue #61) */}
      <QuickChatDialog
        open={quickChatOpen}
        onClose={() => setQuickChatOpen(false)}
        onStart={startQuickChat}
      />
    </Box>
  );
};

export default Chat;
