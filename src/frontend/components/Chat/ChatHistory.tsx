"use client";

import React, { useMemo } from 'react';
import { useInterval } from '@/frontend/hooks/timing';
import { isRepeatClick } from '@/frontend/utils/repeatClick';
import {
  Box,
  List,
  ListItem,
  ListItemButton,
  ListItemText,
  IconButton,
  Typography,
  Divider,
  Button,
  Tooltip,
  TextField,
  InputAdornment,
  Select,
  MenuItem,
  FormControl,
  Chip,
  Collapse,
  Dialog,
  DialogTitle,
  DialogContent,
  DialogContentText,
  DialogActions,
  CircularProgress,
} from '@mui/material';
import AddIcon from '@mui/icons-material/Add';
import BoltIcon from '@mui/icons-material/Bolt';
import ViewSidebarIcon from '@mui/icons-material/ViewSidebar';
import SearchIcon from '@mui/icons-material/Search';
import ClearIcon from '@mui/icons-material/Clear';
import ExpandMoreIcon from '@mui/icons-material/ExpandMore';
import ExpandLessIcon from '@mui/icons-material/ExpandLess';
import DeleteForeverIcon from '@mui/icons-material/DeleteForever';
import DeleteSweepIcon from '@mui/icons-material/DeleteSweep';
import ChatBubbleOutlineRoundedIcon from '@mui/icons-material/ChatBubbleOutlineRounded';
import ScheduleRoundedIcon from '@mui/icons-material/ScheduleRounded';
import AccountTreeRoundedIcon from '@mui/icons-material/AccountTreeRounded';
import WebhookRoundedIcon from '@mui/icons-material/WebhookRounded';
import ApiRoundedIcon from '@mui/icons-material/ApiRounded';
import ExtensionRoundedIcon from '@mui/icons-material/ExtensionRounded';
import AutoAwesomeRoundedIcon from '@mui/icons-material/AutoAwesomeRounded';
import GroupsRoundedIcon from '@mui/icons-material/GroupsRounded';
import HelpOutlineRoundedIcon from '@mui/icons-material/HelpOutlineRounded';
import LinkOffRoundedIcon from '@mui/icons-material/LinkOffRounded';
import FilterListRoundedIcon from '@mui/icons-material/FilterListRounded';
import UnfoldMoreRoundedIcon from '@mui/icons-material/UnfoldMoreRounded';
import UnfoldLessRoundedIcon from '@mui/icons-material/UnfoldLessRounded';
import PushPinRoundedIcon from '@mui/icons-material/PushPinRounded';
import PushPinOutlinedIcon from '@mui/icons-material/PushPinOutlined';
import { ConversationListItem } from './index'; // Import ConversationListItem instead
import type { ChatRevealRequest } from './index';
import { isQuickChatFlowId } from '@/utils/shared/quickChat';
import { isHelperFlowId } from '@/utils/shared/helperFlowId';
import CopyLinkButton from '@/frontend/components/shared/CopyLinkButton';
import { recencyBucket } from '@/utils/shared/flowGrouping';
import { groupItems, CardGroup } from '@/utils/shared/cardGrouping';
import {
  buildWaveLookup,
  waveBucket,
  orderWaveGroups,
  WAVE_ADHOC_KEY,
  WAVE_ARCHIVED_KEY,
} from '@/utils/shared/waveGrouping';
import type { WavesResponse } from '@/shared/types/waves/waves';
import { useWorkspaceUiPreference } from '@/frontend/hooks/useUiPreference';
import ConversationTree from './ConversationTree';
import { buildChainIndex } from '@/utils/shared/conversationChains';
import { CONVERSATION_PINS_PREFERENCE, collectPinnedConversationIds } from '@/utils/shared/conversationPins';
import { alpha, useTheme as useMuiTheme } from '@mui/material/styles';
import { getConversationOrigin } from './conversationOrigin';
import type { ConversationOriginKey } from './conversationOrigin';
import {
  conversationOriginColor,
  conversationStatusColor,
} from './conversationCardPalette';
import {
  resolveDisplayConversationStatus,
  type DisplayConversationStatus,
} from '@/utils/shared/conversationStatus';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { TranslationKey } from '@/frontend/i18n/messages';
import { chatService } from '@/frontend/services/chat';
import StickySearchBar from '@/frontend/components/shared/StickySearchBar';
import ProjectsPanel from '@/frontend/components/Projects/ProjectsPanel';
import { useAutoFocusSearch } from '@/frontend/hooks/useAutoFocusSearch';
import { useKeyedState } from './hooks/useKeyedState';
import { useAnimationFrame, useTimeout } from '@/frontend/hooks/timing';
import { ActionIcon } from '@/frontend/components/shared/actionIcons';

interface ChatHistoryProps {
  conversations: ConversationListItem[]; // Use ConversationListItem[]
  /** Total persisted rows matching the unfiltered sidebar, including unloaded pages. */
  totalConversations?: number;
  hasMoreConversations?: boolean;
  isLoadingMore?: boolean;
  onLoadMore?: () => Promise<void>;
  /** Explicitly materialize all pages for complete bulk-action semantics. */
  onLoadAll?: () => Promise<ConversationListItem[]>;
  /** Refresh pinned families that may live outside the loaded history pages. */
  onPinsChanged?: () => void;
  currentConversationId: string | null;
  /** One-shot, URL-originated request to reveal a conversation (issue #397):
   *  expands the group/chain that contains it and scrolls its row into view
   *  exactly once. Ordinary selection changes intentionally do NOT scroll. */
  revealRequest?: ChatRevealRequest | null;
  onSelectConversation: (id: string) => void;
  onDeleteConversation: (id: string) => void;
  /** Bulk-delete a set of conversations by id (Delete All / Delete Visible). */
  onBulkDelete: (ids: string[]) => Promise<void>;
  /** Stop the run of a conversation that is running or awaiting tool approval.
   *  Rendered as a stop button on those list items — including background
   *  conversations, which otherwise have no reachable Stop at all. */
  onStopConversation?: (id: string) => void;
  onNewConversation: () => void;
  /** Start a Quick Chat (model + optional MCP servers, no saved flow) — issue #61. */
  onQuickChat?: () => void;
  /** Optional: collapse/hide the sidebar. When provided, a toggle button is
   *  rendered next to the header. State is owned by the parent. */
  onCollapse?: () => void;
  /** Whether the sidebar is currently collapsed — flips the toggle button's
   *  tooltip/aria-label between "collapse" and "expand". Defaults to false so
   *  existing call sites that don't pass it keep the previous "hide" wording. */
  collapsed?: boolean;
  /** Map of flowId → flow name, so the sidebar can show which flow each
   *  conversation used (issue #147). Quick-chat pseudo-flows are detected from
   *  their id and labelled "Quick Chat" regardless of this map. */
  flowNames?: Record<string, string>;
  /** Current workspace Persona names, shared with the target selector. */
  personaNames?: Record<string, string>;
}

type GroupMode = 'none' | 'date' | 'flow' | 'origin' | 'wave' | 'chain';
const RECENT_WEEKDAY_MS = 6 * 24 * 60 * 60 * 1000;

type StatusFilter = 'all' | DisplayConversationStatus;
type DateFilter = 'all' | 'today' | '7d' | '30d';
type OriginFilter = 'all' | 'chat' | 'schedule' | 'subflow' | 'meeting';

interface ConversationSearchPage {
  key: string;
  items: ConversationListItem[];
  total: number;
  hasMore: boolean;
  nextCursor?: string;
  indexed?: number;
}

// Persisted per-browser UI preferences (issue #147). Namespaced with the app's
// existing `flujo-ui:` convention so they sit alongside the other list-surface
// preferences (flows/models/mcp sort + fold state).
const PREF = {
  group: 'flujo-ui:chat-sidebar:group',
  status: 'flujo-ui:chat-sidebar:status',
  flow: 'flujo-ui:chat-sidebar:flow',
  date: 'flujo-ui:chat-sidebar:date',
  origin: 'flujo-ui:chat-sidebar:origin',
  filtersOpen: 'flujo-ui:chat-sidebar:filters-open',
  collapsed: 'flujo-ui:chat-sidebar:collapsed',
} as const;

// Bounded retry budget for a URL reveal (issue #397). A row can be one frame
// late (Collapse mount, list re-render); it must never retry forever when a
// filter or a closed mobile drawer keeps it unmounted.
const MAX_REVEAL_ATTEMPTS = 10;
const SEARCH_PAGE_SIZE = 50;
const SEARCH_AGAIN_MS = 3000;

const STATUS_OPTIONS: StatusFilter[] = ['all', 'running', 'awaiting_tool_approval', 'paused_debug', 'completed', 'stopped', 'error'];
const DATE_OPTIONS: DateFilter[] = ['all', 'today', '7d', '30d'];
const GROUP_OPTIONS: GroupMode[] = ['none', 'date', 'flow', 'origin', 'wave', 'chain'];
const ORIGIN_FILTER_OPTIONS: OriginFilter[] = ['all', 'chat', 'schedule', 'subflow', 'meeting'];

function collectLoadedDescendantIds(
  items: ConversationListItem[],
  ancestorId: string,
): string[] {
  const childrenByParent = new Map<string, string[]>();
  for (const item of items) {
    const parentId = item.parentConversationId;
    if (!parentId || parentId === item.id) continue;
    const children = childrenByParent.get(parentId) ?? [];
    children.push(item.id);
    childrenByParent.set(parentId, children);
  }
  const descendants = new Set<string>();
  const pending = [...(childrenByParent.get(ancestorId) ?? [])];
  while (pending.length > 0) {
    const id = pending.pop()!;
    if (id === ancestorId || descendants.has(id)) continue;
    descendants.add(id);
    pending.push(...(childrenByParent.get(id) ?? []));
  }
  return [...descendants];
}

const ORIGIN_ICONS: Record<ConversationOriginKey, React.ElementType> = {
  chat: ChatBubbleOutlineRoundedIcon,
  api: ApiRoundedIcon,
  schedule: ScheduleRoundedIcon,
  trigger: WebhookRoundedIcon,
  subflow: AccountTreeRoundedIcon,
  mcp: ExtensionRoundedIcon,
  internal: AutoAwesomeRoundedIcon,
  meeting: GroupsRoundedIcon,
  unknown: HelpOutlineRoundedIcon,
};

const ChatHistory: React.FC<ChatHistoryProps> = ({
  conversations,
  totalConversations = conversations.length,
  hasMoreConversations = false,
  isLoadingMore = false,
  onLoadMore,
  onLoadAll,
  onPinsChanged,
  currentConversationId,
  revealRequest = null,
  onSelectConversation,
  onDeleteConversation,
  onBulkDelete,
  onStopConversation,
  onNewConversation,
  onQuickChat,
  onCollapse,
  collapsed = false,
  flowNames = {},
  personaNames = {},
}) => {
  const { t, tp, formatDate: formatLocalizedDate } = useI18n();
  const muiTheme = useMuiTheme();
  // Search text is intentionally ephemeral (not persisted): a stale filter
  // silently hiding conversations after a reload would be surprising.
  const [search, setSearch] = React.useState('');
  const searchInputRef = useAutoFocusSearch();
  // Confirmation dialog state for bulk delete (Delete All / Delete Visible).
  const [bulkDeleteDialog, setBulkDeleteDialog] = React.useState<{
    open: boolean; ids: string[]; label: string;
  }>({ open: false, ids: [], label: '' });
  const [bulkResolving, setBulkResolving] = React.useState(false);
  const [deleteLookupId, setDeleteLookupId] = React.useState<string | null>(null);
  const [deleteFamilyDialog, setDeleteFamilyDialog] = React.useState<{
    open: boolean;
    parent: ConversationListItem | null;
    descendantIds: string[];
    lookupFailed: boolean;
  }>({ open: false, parent: null, descendantIds: [], lookupFailed: false });
  // Matching and pagination live on the server; the browser only holds the result
  // pages the user has asked to see.
  const searchAbortRef = React.useRef<AbortController | null>(null);
  const [groupMode, setGroupMode] = useWorkspaceUiPreference<GroupMode>(PREF.group, 'none');
  const [pinnedConversationIds, setPinnedConversationIds] = useWorkspaceUiPreference<string[]>(
    CONVERSATION_PINS_PREFERENCE,
    [],
  );
  const previousPinsRef = React.useRef(pinnedConversationIds);
  React.useEffect(() => {
    if (previousPinsRef.current === pinnedConversationIds) return;
    previousPinsRef.current = pinnedConversationIds;
    onPinsChanged?.();
  }, [pinnedConversationIds, onPinsChanged]);
  const [statusFilter, setStatusFilter] = useWorkspaceUiPreference<StatusFilter>(PREF.status, 'all');
  const [flowFilter, setFlowFilter] = useWorkspaceUiPreference<string>(PREF.flow, 'all');
  const [dateFilter, setDateFilter] = useWorkspaceUiPreference<DateFilter>(PREF.date, 'all');
  const [originFilter, setOriginFilter] = useWorkspaceUiPreference<OriginFilter>(PREF.origin, 'all');
  const [filtersOpen, setFiltersOpen] = useWorkspaceUiPreference<boolean>(PREF.filtersOpen, false);
  const [collapsedGroups, setCollapsedGroups] = useWorkspaceUiPreference<Record<string, boolean>>(
    PREF.collapsed,
    {},
  );
  const trimmedSearch = search.trim();
  const searchKey = `${originFilter}\u0000${trimmedSearch}`;
  // A new query starts over: no page, no error, searching until the first page lands.
  const [searchPage, setSearchPage] = useKeyedState<ConversationSearchPage | null>(searchKey, null);
  const [isSearching, setIsSearching] = useKeyedState(searchKey, trimmedSearch.length > 0);
  const [isLoadingMoreSearch, setIsLoadingMoreSearch] = useKeyedState(searchKey, false);
  const [searchErrorKey, setSearchErrorKey] = useKeyedState<string | null>(searchKey, null);
  const currentSearchPage = trimmedSearch.length > 0 && searchPage?.key === searchKey
    ? searchPage
    : null;
  // While the server still reads older chats, what is shown is asked for again.
  const isIncomplete = currentSearchPage?.indexed !== undefined;
  const searchDelay = !currentSearchPage ? 300 : isIncomplete ? SEARCH_AGAIN_MS : null;
  const sourceConversations = trimmedSearch.length > 0
    ? (currentSearchPage?.items ?? [])
    : conversations;

  // Wave grouping (issue #181): the wave graph is only needed while grouping by
  // wave, so fetch it lazily and refresh it when wave membership changes.
  // Status/title updates do not need another wave request. Failures are tolerated
  // silently — grouping just falls back to the Ad-hoc / Archived buckets.
  const [waves, setWaves] = React.useState<WavesResponse | null>(null);
  const waveMembershipKey = useMemo(
    () => sourceConversations
      .map((conversation) => `${conversation.id}:${conversation.plannedExecutionId ?? ''}`)
      .join('\u0000'),
    [sourceConversations],
  );
  React.useEffect(() => {
    if (groupMode !== 'wave') return;
    let cancelled = false;
    fetch('/api/waves')
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => { if (!cancelled && data) setWaves(data as WavesResponse); })
      .catch(() => { /* ignore — sidebar still renders fallback buckets */ });
    return () => { cancelled = true; };
  }, [groupMode, waveMembershipKey]);

  const waveLookup = useMemo(() => buildWaveLookup(waves), [waves]);

  // Debounce the query, cancel the superseded request, and fetch only the first
  // matching page. Further pages are explicit via the same Load more control as
  // normal sidebar browsing. This prevents a single keystroke from launching a
  // full cursor traversal of the entire conversation collection.
  // Each query gets its own request signal; a newer query aborts the older one at once.
  React.useEffect(() => {
    if (trimmedSearch.length === 0) {
      searchAbortRef.current?.abort();
      searchAbortRef.current = null;
      return undefined;
    }
    const controller = new AbortController();
    searchAbortRef.current?.abort();
    searchAbortRef.current = controller;
    return () => {
      controller.abort();
      if (searchAbortRef.current === controller) searchAbortRef.current = null;
    };
  }, [searchKey]);
  const askForSearchPage = React.useCallback((signal: AbortSignal, cursor?: string) => (
    chatService.listConversationPage({
      limit: SEARCH_PAGE_SIZE,
      cursor,
      search: trimmedSearch,
      dimension: 'all',
      ...(originFilter !== 'all' ? { origin: originFilter } : {}),
      signal,
    })
  ), [originFilter, trimmedSearch]);
  const askForSearchPages = async (signal: AbortSignal, atLeast: number) => {
    let page = await askForSearchPage(signal);
    while (page.nextCursor && page.items.length < atLeast) {
      const next = await askForSearchPage(signal, page.nextCursor);
      page = { ...next, items: [...page.items, ...next.items] };
    }
    return page;
  };
  useTimeout(() => {
    const controller = searchAbortRef.current;
    if (!controller || controller.signal.aborted) return;
    const key = searchKey;
    const shown = searchPage;
    askForSearchPages(controller.signal, currentSearchPage?.items.length ?? 0)
      .then((page) => {
        if (controller.signal.aborted) return;
        setSearchPage((previous) => previous === shown ? { key, ...page } : previous);
        setSearchErrorKey(null);
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted || (error as { name?: string })?.name === 'AbortError') return;
        setSearchPage((previous) => previous?.key === key
          ? { ...previous }
          : { key, items: [], total: 0, hasMore: false });
        setSearchErrorKey(key);
      })
      .finally(() => {
        if (searchAbortRef.current === controller && !controller.signal.aborted) {
          setIsSearching(false);
        }
      });
  }, trimmedSearch.length > 0 ? searchDelay : null, currentSearchPage ?? searchKey);

  const loadMoreSearchResults = React.useCallback(async () => {
    const page = currentSearchPage;
    const controller = searchAbortRef.current;
    if (!page?.hasMore || !page.nextCursor || !controller || controller.signal.aborted || isLoadingMoreSearch) {
      return;
    }
    setIsLoadingMoreSearch(true);
    setSearchErrorKey(null);
    try {
      const next = await askForSearchPage(controller.signal, page.nextCursor);
      if (controller.signal.aborted) return;
      setSearchPage((previous) => {
        if (!previous || previous.key !== searchKey) return previous;
        const seen = new Set(previous.items.map((item) => item.id));
        const additions = next.items.filter((item) => !seen.has(item.id));
        return { key: searchKey, ...next, items: [...previous.items, ...additions] };
      });
    } catch (error) {
      if (controller.signal.aborted || (error as { name?: string })?.name === 'AbortError') return;
      setSearchErrorKey(searchKey);
    } finally {
      if (searchAbortRef.current === controller && !controller.signal.aborted) {
        setIsLoadingMoreSearch(false);
      }
    }
  }, [askForSearchPage, currentSearchPage, isLoadingMoreSearch, searchKey]);

  // Format date for display
  const [now, setNow] = React.useState<number>(() => Date.now());
  useInterval(() => setNow(Date.now()), 60_000);

  const formatFullTimestamp = (timestamp: number) =>
    formatLocalizedDate(timestamp, {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit'
    });

  const formatTimestamp = (timestamp: number) => {
    if (new Date(timestamp).toDateString() === new Date(now).toDateString()) {
      return formatLocalizedDate(timestamp, { hour: '2-digit', minute: '2-digit' });
    }
    if (now - timestamp < RECENT_WEEKDAY_MS) return formatLocalizedDate(timestamp, { weekday: 'short' });
    return formatLocalizedDate(timestamp, { month: 'short', day: 'numeric' });
  };

  const statusLabel = (status: StatusFilter) => ({
    all: t('chat.status.any'),
    running: t('chat.status.processing'),
    awaiting_tool_approval: t('chat.status.awaiting'),
    paused_debug: t('chat.status.paused'),
    completed: t('chat.status.completed'),
    stopped: t('chat.status.stopped'),
    capped: t('chat.status.capped'),
    error: t('chat.status.error'),
  })[status];

  const dateLabel = (filter: DateFilter) => ({
    all: t('chat.date.any'),
    today: t('chat.date.day'),
    '7d': t('chat.date.week'),
    '30d': t('chat.date.month'),
  })[filter];

  const groupLabel = (mode: GroupMode) => ({
    none: t('chat.group.none'),
    date: t('chat.group.date'),
    flow: t('chat.group.agent'),
    origin: t('chat.group.origin'),
    wave: t('chat.group.wave'),
    chain: t('chat.group.chain'),
  })[mode];

  const originLabel = React.useCallback(
    (key: ConversationOriginKey) => t(`chat.origin.${key}` as TranslationKey),
    [t],
  );

  const originDescription = React.useCallback(
    (key: ConversationOriginKey) => t(`chat.origin.description.${key}` as TranslationKey),
    [t],
  );

  const originFilterLabel = React.useCallback(
    (key: OriginFilter) => key === 'all'
      ? t('chat.history.anyOrigin')
      : key === 'subflow'
        ? t('chat.history.originSubflow')
        : originLabel(key),
    [originLabel, t],
  );

  // Get status description for tooltip
  const getStatusDescription = (status?: DisplayConversationStatus) => {
    switch (status) {
      case 'running': return t('chat.status.processing');
      case 'awaiting_tool_approval': return t('chat.status.waitingTooltip');
      case 'paused_debug': return t('chat.status.pausedTooltip');
      case 'completed': return t('chat.status.completed');
      case 'stopped': return t('chat.status.stopped');
      case 'capped': return t('chat.status.capped');
      case 'error': return t('chat.status.error');
      default: return '';
    }
  };

  // Persona identity survives Core changes and exists before the first run.
  // Archived evidence must never resolve a retained id back to a live name.
  const targetMeta = React.useCallback(
    ({ flowId, personaId, personaArchived }: ConversationListItem): { key: string; label: string } => {
      if (personaArchived) return { key: 'persona:__archived__', label: t('chat.history.archivedPersona') };
      if (personaId) return { key: `persona:${personaId}`, label: personaNames[personaId] ?? t('chat.target.persona') };
      if (!flowId) return { key: 'flow:__none__', label: t('chat.history.noAgent') };
      if (isQuickChatFlowId(flowId)) return { key: 'flow:__quickchat__', label: t('chat.quick.title') };
      if (isHelperFlowId(flowId)) return { key: 'flow:__helper__', label: t('chat.history.helperAgent') };
      return { key: `flow:${flowId}`, label: flowNames[flowId] ?? t('chat.history.unknownAgent') };
    },
    [flowNames, personaNames, t],
  );

  // Distinct flow options for the flow filter, derived from the conversations
  // actually present (deduped by grouping key), sorted A–Z by label.
  const flowOptions = useMemo(() => {
    const map = new Map<string, string>();
    for (const c of sourceConversations) {
      const meta = targetMeta(c);
      if (!map.has(meta.key)) map.set(meta.key, meta.label);
    }
    return Array.from(map.entries())
      .map(([key, label]) => ({ key, label }))
      .sort((a, b) => a.label.localeCompare(b.label));
  }, [sourceConversations, targetMeta]);

  // Search is already resolved by the server. Apply the remaining presentation
  // filters to the loaded result page, then sort most-recent-first.
  const filterConversations = React.useCallback((source: ConversationListItem[]) => {
    const now = Date.now();
    const DAY = 24 * 60 * 60 * 1000;
    const dateCutoff =
      dateFilter === 'today' ? now - DAY
      : dateFilter === '7d' ? now - 7 * DAY
      : dateFilter === '30d' ? now - 30 * DAY
      : 0;

    return source
      .filter((c) => {
        if (statusFilter !== 'all' && resolveDisplayConversationStatus(c) !== statusFilter) return false;
        if (flowFilter !== 'all' && targetMeta(c).key !== flowFilter) return false;
        if (originFilter !== 'all' && getConversationOrigin(c).key !== originFilter) return false;
        if (dateCutoff && c.updatedAt < dateCutoff) return false;
        return true;
      })
      .sort((a, b) => (b.lastUserMessageAt ?? b.updatedAt) - (a.lastUserMessageAt ?? a.updatedAt));
  }, [statusFilter, flowFilter, originFilter, dateFilter, targetMeta]);

  const filtered = useMemo(
    () => filterConversations(sourceConversations),
    [filterConversations, sourceConversations],
  );

  // Resolve membership before filtering so a hidden parent still pins its children.
  const pinnedIds = useMemo(
    () => collectPinnedConversationIds([...conversations, ...sourceConversations], pinnedConversationIds),
    [conversations, sourceConversations, pinnedConversationIds],
  );
  const pinnedConversations = useMemo(() => filtered.filter((c) => pinnedIds.has(c.id)), [filtered, pinnedIds]);
  const unpinnedConversations = useMemo(() => filtered.filter((c) => !pinnedIds.has(c.id)), [filtered, pinnedIds]);
  const pinnedChainIndex = useMemo(() => buildChainIndex(pinnedConversations), [pinnedConversations]);

  // Build the (optionally grouped) sections to render.
  const groups: CardGroup<ConversationListItem>[] = useMemo(() => {
    if (groupMode === 'none') {
      return [{ key: 'all', label: '', items: unpinnedConversations }];
    }
    if (groupMode === 'wave') {
      // Bucket by wave; keep the Ad-hoc / Archived fallback buckets last.
      return orderWaveGroups(
        groupItems(unpinnedConversations, (c) => waveBucket(c.plannedExecutionId, waveLookup)),
      ).map((group) => ({
        ...group,
        label: group.key === 'wave:__adhoc__'
          ? t('chat.group.adhoc')
          : group.key === 'wave:__archived__'
            ? t('chat.group.archived')
            : group.label,
      }));
    }
    return groupItems(unpinnedConversations, (c) => {
       if (groupMode === 'date') {
         const bucket = recencyBucket(c.updatedAt);
         const labels: Record<string, string> = {
           'recency:unknown': t('flows.group.noDate'),
           'recency:today': t('flows.group.today'),
           'recency:week': t('flows.group.week'),
           'recency:month': t('flows.group.month'),
           'recency:older': t('flows.group.older'),
         };
         return { ...bucket, label: labels[bucket.key] ?? bucket.label };
       }
      if (groupMode === 'origin') {
        const origin = getConversationOrigin(c);
         return { key: `origin:${origin.key}`, label: originLabel(origin.key) };
      }
      return targetMeta(c);
    });
  }, [unpinnedConversations, groupMode, targetMeta, waveLookup, originLabel, t]);

  const toggleGroup = (key: string) => {
    setCollapsedGroups((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  // "By chain" grouping (issue #182): nest child conversations under the parent
  // that spawned them, using the persisted parentConversationId links. The
  // index is only built while that mode is active. When a parent is missing
  // from this page/filter the child falls back to its chain root, and if that
  // is missing too it renders at the top level flagged as detached, so a
  // subagent run is never mistaken for a real chain root (see buildChainIndex).
  const chainIndex = useMemo(
    () =>
      groupMode === 'chain'
        ? buildChainIndex(unpinnedConversations)
        : { roots: [], childrenByParent: new Map(), detachedIds: new Set<string>() },
    [groupMode, unpinnedConversations],
  );
  // Per-node expand state is session-only (not persisted): a node is expanded
  // unless explicitly collapsed, so chains are visible by default.
  const [expandedChains, setExpandedChains] = React.useState<Record<string, boolean>>({});
  const toggleChain = React.useCallback((id: string) => {
    setExpandedChains((prev) => ({ ...prev, [id]: prev[id] === false ? true : false }));
  }, []);

  // Wave grouping hierarchy (issue #214): within each wave bucket, nest
  // conversations by their RUNTIME parent chain (the same `parentConversationId`
  // links "Group by chain" uses) so every execution *run* is its own node —
  // ap-01 run → ap-02 run → ap-03 run — instead of collapsing all runs onto the
  // single planned-execution node. The lineage is recorded by the scheduler
  // when a flow-event/signal fire threads the upstream run as parentRunId.
  // Reuses the chain tree's session-only, expanded-by-default toggle state.
  const waveChainByGroup = useMemo(() => {
    const map = new Map<string, ReturnType<typeof buildChainIndex>>();
    if (groupMode !== 'wave') return map;
    for (const g of groups) {
      // Fallback buckets combine unrelated runs and remain flat, even when
      // those runs retain parent links from earlier execution chains (#220).
      if (g.key !== WAVE_ADHOC_KEY && g.key !== WAVE_ARCHIVED_KEY) {
        map.set(g.key, buildChainIndex(g.items));
      }
    }
    return map;
  }, [groupMode, groups]);

  const expandableChainIds = useMemo(() => {
    const ids = new Set<string>(pinnedChainIndex.childrenByParent.keys());
    if (groupMode === 'chain') {
      chainIndex.childrenByParent.forEach((_children, parentId) => ids.add(parentId));
    } else if (groupMode === 'wave') {
      waveChainByGroup.forEach((index) => {
        index.childrenByParent.forEach((_children, parentId) => ids.add(parentId));
      });
    }
    return [...ids];
  }, [chainIndex, groupMode, waveChainByGroup, pinnedChainIndex]);

  const setAllHierarchyExpanded = React.useCallback((expanded: boolean) => {
    setExpandedChains((previous) => {
      const next = { ...previous };
      expandableChainIds.forEach((id) => { next[id] = expanded; });
      return next;
    });
    if (groupMode === 'wave') {
      setCollapsedGroups((previous) => {
        const next = { ...previous };
        groups.forEach((group) => { next[group.key] = !expanded; });
        return next;
      });
    }
  }, [expandableChainIds, groupMode, groups, setCollapsedGroups]);

  const showHierarchyControls =
    expandableChainIds.length > 0
    || (groupMode === 'wave' && groups.length > 0);

  // --- URL reveal (issue #397) ---------------------------------------------
  // Opening a chat through `/chat?conversation=<id>` must actually SHOW that
  // row: un-collapse the group / chain ancestors hiding it, then scroll it into
  // view exactly once per request. Everything is keyed to the parent's
  // monotonic `requestKey`, so ordinary clicks, streamed status updates and
  // unrelated rerenders never scroll the sidebar (and nothing ever calls
  // `.focus()`, which would steal focus from the chat composer).
  const listRef = React.useRef<HTMLUListElement | null>(null);
  const revealedKeyRef = React.useRef<number | null>(null);
  const pendingRevealKeyRef = React.useRef<number | null>(null);
  const revealAttemptsRef = React.useRef(0);
  const [revealAttempt, setRevealAttempt] = React.useState(0);
  const requestFrame = useAnimationFrame();

  React.useEffect(() => {
    if (!revealRequest) return;
    const { id, requestKey } = revealRequest;
    if (revealedKeyRef.current === requestKey) return; // already revealed once
    // The reveal follows the selection: a mismatch means the request is stale,
    // or the parent's selection has not committed yet (this effect re-runs).
    if (id !== currentConversationId) return;
    if (typeof window === 'undefined') return;

    if (pendingRevealKeyRef.current !== requestKey) {
      pendingRevealKeyRef.current = requestKey;
      revealAttemptsRef.current = 0;
    }

    // Search/filters may legitimately exclude the row. Never silently clear the
    // user's persisted preferences -- stay pending (without burning the retry
    // budget) until the effective list contains the target again.
    if (!filtered.some((c) => c.id === id)) return;

    // 1. Grouped modes: explicitly OPEN the containing group (never toggle, so
    //    the effect is idempotent). The key comes from the same `groups` memo
    //    that renders the sections, so it cannot drift from what is rendered.
    const group = groupMode !== 'none' && groupMode !== 'chain'
      ? groups.find((g) => g.items.some((item) => item.id === id))
      : undefined;
    if (group && collapsedGroups[group.key]) {
      setCollapsedGroups((prev) => (prev[group.key] ? { ...prev, [group.key]: false } : prev));
      return; // re-runs once the group has committed open
    }

    // 2. Tree modes (chain, and the per-wave trees): find every collapsed
    //    ancestor on the rendered path. `ConversationTree` unmounts collapsed
    //    children, so an ancestor left closed keeps the row out of the DOM.
    const collapsedAncestors: string[] = [];
    const tree = pinnedIds.has(id)
      ? pinnedChainIndex
      : groupMode === 'chain' ? chainIndex
      : group
        ? waveChainByGroup.get(group.key)
        : undefined;
    if (tree) {
      const parentOf = new Map<string, string>();
      const childrenByParent = tree.childrenByParent as Map<string, ConversationListItem[]>;
      for (const [parentId, children] of childrenByParent) {
        for (const child of children) parentOf.set(child.id, parentId);
      }
      const seen = new Set<string>([id]);
      let cursor = parentOf.get(id);
      while (cursor && !seen.has(cursor)) {
        seen.add(cursor);
        if (expandedChains[cursor] === false) collapsedAncestors.push(cursor);
        cursor = parentOf.get(cursor);
      }
    }

    // 3. On the next frame, open those ancestors (this effect runs again once
    //    they have committed open), or scroll the mounted row once.
    //    `block: 'nearest'` keeps an already visible row exactly where it is
    //    instead of re-centering the list.
    return requestFrame(() => {
      if (collapsedAncestors.length > 0) {
        setExpandedChains((prev) => {
          const next = { ...prev };
          for (const ancestor of collapsedAncestors) next[ancestor] = true;
          return next;
        });
        return;
      }
      const row = listRef.current
        ? Array.from(listRef.current.querySelectorAll<HTMLElement>('[data-conversation-id]'))
            .find((element) => element.getAttribute('data-conversation-id') === id)
        : undefined;
      if (row) {
        revealedKeyRef.current = requestKey;
        row.scrollIntoView({ block: 'nearest', behavior: 'auto' });
        return;
      }
      revealAttemptsRef.current += 1;
      if (revealAttemptsRef.current >= MAX_REVEAL_ATTEMPTS) {
        // Bounded: e.g. a closed mobile drawer never mounts the row. Consume
        // the request rather than spinning frames forever.
        revealedKeyRef.current = requestKey;
        return;
      }
      setRevealAttempt((attempt) => attempt + 1);
    });
  }, [
    revealRequest,
    currentConversationId,
    filtered,
    groups,
    groupMode,
    collapsedGroups,
    setCollapsedGroups,
    chainIndex,
    pinnedIds,
    pinnedChainIndex,
    waveChainByGroup,
    expandedChains,
    revealAttempt,
  ]);

  const activeFilterCount =
    (statusFilter !== 'all' ? 1 : 0) +
    (flowFilter !== 'all' ? 1 : 0) +
    (originFilter !== 'all' ? 1 : 0) +
    (dateFilter !== 'all' ? 1 : 0);
  const activeControlCount = activeFilterCount + (groupMode !== 'none' ? 1 : 0);

  // `detached` = this row's parent chain could not be resolved in the current
  // view; the tree placement is a fallback, so the card says so explicitly.
  const renderConversation = (
    conversation: ConversationListItem,
    opts?: { detached?: boolean },
  ) => {
    const detached = opts?.detached === true;
    const directlyPinned = pinnedConversationIds.includes(conversation.id);
    const pinLabel = t(directlyPinned ? 'chat.history.unpin' : 'chat.history.pin');
    // Any conversation whose run is still alive — executing or holding
    // tool calls (awaiting approval) — gets a stop button, so a run can
    // be stopped without first switching to its conversation.
    const stoppable =
      !!onStopConversation &&
      (conversation.status === 'running' || conversation.status === 'awaiting_tool_approval');
    const meta = targetMeta(conversation);
    const isPersona = meta.key.startsWith('persona:');
    const isQuickChat = meta.key === 'flow:__quickchat__';
    const selected = conversation.id === currentConversationId;
    const origin = getConversationOrigin(conversation);
    const localizedOriginLabel = originLabel(origin.key);
    const localizedOriginDescription = originDescription(origin.key);
    const OriginIcon = ORIGIN_ICONS[origin.key];
    const originColor = conversationOriginColor(origin.key, muiTheme);
    const displayStatus = resolveDisplayConversationStatus(conversation);
    const statusColor = conversationStatusColor(displayStatus, muiTheme);
    const live = displayStatus === 'running' || displayStatus === 'awaiting_tool_approval';
    const metaTextSx = { display: 'inline-flex', alignItems: 'center', gap: 0.4, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis' } as const;

    return (
      <ListItem
        key={conversation.id}
        // Stable reveal target for URL deep links (issue #397). Looked up by
        // attribute comparison (not selector interpolation) so an arbitrary id
        // can never break or inject into the query.
        data-conversation-id={conversation.id}
        data-conversation-origin={origin.key}
        disablePadding
        secondaryAction={
          <Box
            className="conversation-card-actions"
            sx={{
              display: 'flex',
              zIndex: 2,
              gap: 0.1,
              opacity: 0,
              transition: 'opacity 140ms ease',
              bgcolor: alpha(muiTheme.palette.background.paper, 0.9),
              borderRadius: 1,
              '& .MuiIconButton-root': { width: 24, height: 24, p: 0.25 },
              '& .MuiSvgIcon-root': { fontSize: 15 },
            }}
          >
            <Tooltip disableInteractive title={pinLabel}>
              <IconButton
                size="small"
                aria-label={pinLabel}
                aria-pressed={directlyPinned}
                onClick={(e) => {
                  e.stopPropagation();
                  setPinnedConversationIds((previous) => previous.includes(conversation.id)
                    ? previous.filter((id) => id !== conversation.id)
                    : [...previous, conversation.id]);
                }}
              >
                {directlyPinned
                  ? <PushPinRoundedIcon color="primary" fontSize="small" />
                  : <PushPinOutlinedIcon fontSize="small" />}
              </IconButton>
            </Tooltip>
            {stoppable && (
              <Tooltip disableInteractive title={t('chat.history.stop')}>
                <IconButton
                  edge="end"
                  size="small"
                  aria-label={t('chat.history.stop')}
                  onClick={(e) => {
                    e.stopPropagation();
                    onStopConversation!(conversation.id);
                  }}
                >
                  <ActionIcon.Stop color="error" fontSize="small" />
                </IconButton>
              </Tooltip>
            )}
            <CopyLinkButton target={{ kind: 'conversation', id: conversation.id }} />
            <Tooltip disableInteractive title={t('chat.history.delete')}>
              <IconButton
                edge="end"
                size="small"
                aria-label={t('chat.history.delete')}
                disabled={deleteLookupId === conversation.id}
                onClick={(e) => {
                  e.stopPropagation();
                  if (isRepeatClick(e)) return;
                  void requestDeleteConversation(conversation);
                }}
              >
                {deleteLookupId === conversation.id
                  ? <CircularProgress size={14} />
                  : <ActionIcon.Delete fontSize="small" />}
              </IconButton>
            </Tooltip>
          </Box>
        }
        sx={{
          // Keep the 50-row hierarchy searchable and scrollable without paying
          // layout/paint costs for rows far outside the sidebar viewport.
          contentVisibility: 'auto',
          contain: 'layout paint style',
          containIntrinsicSize: '0 40px',
          position: 'relative',
          mb: 0.25,
          borderRadius: 1,
          overflow: 'hidden',
          bgcolor: selected ? alpha(muiTheme.palette.primary.main, 0.12) : 'transparent',
          transition: 'background-color 140ms ease',
          '&::before': {
            content: '""',
            position: 'absolute',
            inset: '8px auto 8px 0',
            width: 3,
            borderRadius: '0 3px 3px 0',
            bgcolor: originColor,
            opacity: selected ? 1 : 0.75,
          },
          '&:hover': {
            bgcolor: alpha(muiTheme.palette.primary.main, selected ? 0.16 : 0.05),
            '& .conversation-card-actions': { opacity: 1 },
          },
          '&:focus-within .conversation-card-actions': { opacity: 1 },
          '@media (hover: none)': { '& .conversation-card-actions': { opacity: 1 } },
          // Raise MUI's absolutely-positioned secondary-action wrapper above
          // the row button so it remains the pointer target over it.
          '& > .MuiListItemSecondaryAction-root': { zIndex: 2, right: 6 },
        }}
      >
        <ListItemButton
          selected={selected}
          onClick={() => onSelectConversation(conversation.id)}
          aria-label={t('chat.history.openAria', {
            title: conversation.title,
            origin: localizedOriginLabel,
            status: getStatusDescription(displayStatus) || t('chat.history.unknown'),
          })}
          aria-describedby={conversation.foundText ? `found-in-${conversation.id}` : undefined}
          sx={{
            position: 'relative',
            zIndex: 1,
            minHeight: 0,
            pl: 1.25,
            pr: 1,
            py: 0.45,
            borderRadius: 'inherit',
            '&.Mui-selected, &.Mui-selected:hover, &:hover': { bgcolor: 'transparent' },
          }}
        >
          <ListItemText
            sx={{ my: 0, minWidth: 0 }}
            primary={
              <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.75, minWidth: 0 }}>
                <Box
                  component="span"
                  aria-hidden="true"
                  sx={{
                    width: 7,
                    height: 7,
                    flexShrink: 0,
                    borderRadius: '50%',
                    bgcolor: statusColor,
                    boxShadow: live ? `0 0 0 3px ${alpha(statusColor, 0.2)}` : 'none',
                  }}
                />
                <Tooltip disableInteractive title={conversation.title} enterDelay={500}>
                  <Typography
                    component="span"
                    sx={{
                      flex: 1,
                      minWidth: 0,
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                      fontSize: '0.8rem',
                      lineHeight: 1.35,
                      fontWeight: selected ? 650 : 520,
                      color: selected ? 'primary.main' : 'text.primary',
                    }}
                  >
                    {conversation.title}
                  </Typography>
                </Tooltip>
                <Typography
                  component="span"
                  title={formatFullTimestamp(conversation.updatedAt)}
                  sx={{ flexShrink: 0, whiteSpace: 'nowrap', fontSize: '0.68rem', color: 'text.secondary' }}
                >
                  {formatTimestamp(conversation.updatedAt)}
                </Typography>
              </Box>
            }
            secondary={<>
              <Box
                component="span"
                sx={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 0.9,
                  minWidth: 0,
                  pl: '13px',
                  mt: 0.1,
                  overflow: 'hidden',
                  whiteSpace: 'nowrap',
                  fontSize: '0.7rem',
                  lineHeight: 1.3,
                  color: 'text.secondary',
                }}
              >
                {/* Which flow this conversation used (issue #147) — hidden when
                    grouping by flow to avoid redundancy with the section header. */}
                {groupMode !== 'flow' && (
                  <Tooltip disableInteractive title={isQuickChat ? t('chat.history.quickNoAgent') : isPersona ? t('chat.history.personaNamed', { persona: meta.label }) : t('chat.history.agentNamed', { agent: meta.label })}>
                    <Box component="span" sx={{ ...metaTextSx, color: isQuickChat ? 'secondary.main' : undefined }}>
                      {isQuickChat && <BoltIcon sx={{ fontSize: 12 }} />}
                      <span>{meta.label}</span>
                    </Box>
                  </Tooltip>
                )}
                {groupMode !== 'origin' && (
                  <Tooltip
                    disableInteractive
                    title={`${localizedOriginDescription}${origin.inferred ? ` (${t('chat.history.inferred')})` : ''}`}
                  >
                    <Box component="span" sx={{ ...metaTextSx, flexShrink: 0, color: originColor }}>
                      <OriginIcon sx={{ fontSize: 12 }} />
                      <span>{localizedOriginLabel}</span>
                    </Box>
                  </Tooltip>
                )}
                {conversation.sessionKey && (
                  <Tooltip disableInteractive title={t('chat.history.session', { key: conversation.sessionKey })}>
                    <Box component="span" sx={metaTextSx}>
                      {t('chat.history.session', { key: conversation.sessionKey })}
                    </Box>
                  </Tooltip>
                )}
                {/* Parent chain unresolved in this view (paginated off the page,
                    hidden by a filter, deleted, or an ephemeral parent that was
                    never persisted). Without this the row is indistinguishable
                    from a genuine top-level automation/user chat. */}
                {detached && (
                  <Tooltip disableInteractive title={t('chat.chain.detachedHelp')}>
                    <Box component="span" sx={{ ...metaTextSx, flexShrink: 0, fontStyle: 'italic' }}>
                      <LinkOffRoundedIcon sx={{ fontSize: 12 }} />
                      <span>{t('chat.chain.detached')}</span>
                    </Box>
                  </Tooltip>
                )}
              </Box>
              {conversation.foundText && (
                <Box
                  id={`found-in-${conversation.id}`}
                  sx={{
                    display: '-webkit-box',
                    WebkitBoxOrient: 'vertical',
                    WebkitLineClamp: 2,
                    overflow: 'hidden',
                    overflowWrap: 'anywhere',
                    pl: '13px',
                    mt: 0.25,
                    fontSize: '0.74rem',
                    lineHeight: 1.35,
                    color: 'text.primary',
                  }}
                >
                  {conversation.foundText}
                </Box>
              )}
            </>}
            slotProps={{ secondary: { component: 'div' } }}
          />
        </ListItemButton>
      </ListItem>
    );
  };

  const searchActive = trimmedSearch.length > 0;
  const searchFailed = searchErrorKey === searchKey;
  const searchPending = searchActive && !currentSearchPage && !searchFailed;
  const totalCount = searchActive ? (currentSearchPage?.total ?? 0) : totalConversations;
  const matchCount = filtered.length;

  const requestDeleteConversation = async (conversation: ConversationListItem) => {
    if (deleteLookupId) return;
    setDeleteLookupId(conversation.id);
    const locallyAvailable = Array.from(
      new Map([...conversations, ...sourceConversations].map((item) => [item.id, item])).values(),
    );
    const loadedIds = new Set(collectLoadedDescendantIds(locallyAvailable, conversation.id));
    const collectionIsComplete = !hasMoreConversations && conversations.length >= totalConversations;
    try {
      if (!collectionIsComplete) {
        const serverDescendants = await chatService.listAllConversationPages({
          descendantsOf: conversation.id,
        });
        serverDescendants.forEach((item) => loadedIds.add(item.id));
      }
      const descendantIds = [...loadedIds];
      if (descendantIds.length === 0) {
        onDeleteConversation(conversation.id);
        return;
      }
      setDeleteFamilyDialog({
        open: true,
        parent: conversation,
        descendantIds,
        lookupFailed: false,
      });
    } catch {
      setDeleteFamilyDialog({
        open: true,
        parent: conversation,
        descendantIds: [...loadedIds],
        lookupFailed: true,
      });
    } finally {
      setDeleteLookupId(null);
    }
  };

  const openDeleteAllDialog = async () => {
    setBulkResolving(true);
    try {
      const all = onLoadAll ? await onLoadAll() : conversations;
      setBulkDeleteDialog({
        open: true,
        ids: all.map(c => c.id),
        label: tp('chat.history.deleteAllQuestion', all.length),
      });
    } finally {
      setBulkResolving(false);
    }
  };

  const openDeleteVisibleDialog = async () => {
    setBulkResolving(true);
    try {
      const completeSource = searchActive
        ? await chatService.listAllConversationPages({
          search: trimmedSearch,
          dimension: 'all',
          ...(originFilter !== 'all' ? { origin: originFilter } : {}),
        })
        : (onLoadAll ? await onLoadAll() : conversations);
      const visible = filterConversations(completeSource);
      setBulkDeleteDialog({
        open: true,
        ids: visible.map(c => c.id),
        label: tp('chat.history.deleteVisibleQuestion', visible.length),
      });
    } finally {
      setBulkResolving(false);
    }
  };

  return (
    <>
      <Box
        sx={{
          px: 1,
          py: 0.6,
          display: 'flex',
          flexWrap: 'wrap',
          justifyContent: 'space-between',
          alignItems: 'center',
          columnGap: 0.5,
          rowGap: 0.5,
          '& .MuiButton-root': { minHeight: 26, px: 1, fontSize: '0.75rem', whiteSpace: 'nowrap' },
          '& .MuiButton-startIcon': { mr: 0.5, '& > *:nth-of-type(1)': { fontSize: 16 } },
        }}
      >
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5, flex: '1 0 auto', maxWidth: '100%', minWidth: 0 }}>
          {onCollapse && (
            <Tooltip disableInteractive title={collapsed ? t('chat.history.expand') : t('chat.history.collapse')}>
              <IconButton size="small" onClick={onCollapse} aria-label={collapsed ? t('chat.history.expand') : t('chat.history.collapse')}>
                <ViewSidebarIcon fontSize="small" />
              </IconButton>
            </Tooltip>
          )}
          <Box sx={{ flex: '1 1 auto', minWidth: 0, display: 'flex', alignItems: 'baseline', gap: 0.5 }}>
            <Typography noWrap title={t('chat.history.agentRuns')} sx={{ fontSize: '0.85rem', fontWeight: 650 }}>
              {t('chat.history.title')}
            </Typography>
            {totalConversations > 0 && (
              <Typography component="span" sx={{ fontSize: '0.7rem', color: 'text.secondary', flexShrink: 0 }}>
                {totalConversations}
              </Typography>
            )}
          </Box>
        </Box>
        <Box sx={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 0.5, flexShrink: 0, ml: 'auto', maxWidth: '100%' }}>
          {totalConversations > 0 && (
            <Tooltip disableInteractive title={t('chat.history.deleteAll')}>
              <span>{/* span wrapper needed for Tooltip on (potentially) disabled buttons */}
                <IconButton
                  size="small"
                  color="error"
                  aria-label={t('chat.history.deleteAll')}
                  disabled={bulkResolving}
                  onClick={() => void openDeleteAllDialog()}
                >
                  <DeleteForeverIcon fontSize="small" />
                </IconButton>
              </span>
            </Tooltip>
          )}
          {filtered.length > 0 && (searchActive || activeFilterCount > 0) && (
            <Tooltip disableInteractive title={t('chat.history.deleteVisible')}>
              <span>
                <IconButton
                  size="small"
                  color="error"
                  aria-label={t('chat.history.deleteVisible')}
                  disabled={bulkResolving}
                  onClick={() => void openDeleteVisibleDialog()}
                >
                  <DeleteSweepIcon fontSize="small" />
                </IconButton>
              </span>
            </Tooltip>
          )}
          {onQuickChat && (
            <Tooltip disableInteractive title={t('chat.history.quickHelp')}>
              <IconButton
                color="primary"
                aria-label={t('chat.history.quickHelp')}
                onClick={onQuickChat}
                size="small"
                sx={{ border: 1, borderColor: 'divider', width: 26, height: 26 }}
              >
                <BoltIcon sx={{ fontSize: 16 }} />
              </IconButton>
            </Tooltip>
          )}
          <Button
            variant="contained"
            color="primary"
            data-tour="chat-new-conversation"
            startIcon={<AddIcon />}
            onClick={(event) => {
              if (!isRepeatClick(event)) onNewConversation();
            }}
            size="small"
          >
            {t('chat.history.new')}
          </Button>
        </Box>
      </Box>

      <Divider />

      {/* The workspace's projects: the folder new chats start in. */}
      <ProjectsPanel />

      {/* Search + filter + group controls (issue #147). */}
      <Box
        sx={{
          px: 1,
          pt: 0.75,
          pb: 0.5,
          display: 'flex',
          flexDirection: 'column',
          gap: 0.5,
          '& .MuiOutlinedInput-root': { minHeight: 30, fontSize: '0.78rem' },
          '& .MuiOutlinedInput-input': { py: 0.5 },
        }}
      >
        <StickySearchBar mode="container">
          <Box sx={{ display: 'flex', gap: 1 }}>
            <TextField
              size="small"
              sx={{ flex: 1 }}
              inputRef={searchInputRef}
              placeholder={t('chat.history.search')}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              slotProps={{ input: {
                startAdornment: (
                  <InputAdornment position="start">
                    <SearchIcon fontSize="small" />
                  </InputAdornment>
                ),
                endAdornment: search || isSearching ? (
                  <InputAdornment position="end">
                    {isSearching && <CircularProgress size={16} aria-label={t('chat.history.searching')} />}
                    {search && (
                      <IconButton size="small" aria-label={t('chat.history.clearSearch')} onClick={() => setSearch('')}>
                        <ClearIcon fontSize="small" />
                      </IconButton>
                    )}
                  </InputAdornment>
                ) : undefined,
              } }}
            />
          </Box>
        </StickySearchBar>
        <Button
          size="small"
          color="inherit"
          startIcon={<FilterListRoundedIcon />}
          endIcon={filtersOpen ? <ExpandLessIcon /> : <ExpandMoreIcon />}
          aria-expanded={filtersOpen}
          aria-controls="chat-sidebar-filter-controls"
          onClick={() => setFiltersOpen((open) => !open)}
          sx={{ alignSelf: 'stretch', justifyContent: 'flex-start', color: 'text.secondary', minHeight: 24, py: 0, fontSize: '0.72rem', fontWeight: 600 }}
        >
          {t('chat.history.filters')}
          {activeControlCount > 0 && (
            <Chip
              label={activeControlCount}
              size="small"
              color="primary"
              sx={{ ml: 1, height: 20, '& .MuiChip-label': { px: 0.75 } }}
            />
          )}
        </Button>
        <Collapse in={filtersOpen} timeout="auto">
          <Box id="chat-sidebar-filter-controls" sx={{ display: 'flex', flexWrap: 'wrap', gap: 1 }}>
            <FormControl size="small" sx={{ minWidth: 128, flex: '1 1 128px' }}>
              <Select
                value={groupMode}
                onChange={(e) => setGroupMode(e.target.value as GroupMode)}
                inputProps={{ 'aria-label': t('chat.history.groupAria') }}
              >
                {GROUP_OPTIONS.map((option) => (
                  <MenuItem key={option} value={option}>{groupLabel(option)}</MenuItem>
                ))}
              </Select>
            </FormControl>
            <FormControl size="small" sx={{ minWidth: 128, flex: '1 1 128px' }}>
              <Select
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value as StatusFilter)}
                inputProps={{ 'aria-label': t('chat.history.filterStatus') }}
              >
                {STATUS_OPTIONS.map((option) => (
                  <MenuItem key={option} value={option}>{statusLabel(option)}</MenuItem>
                ))}
              </Select>
            </FormControl>
            <FormControl size="small" sx={{ minWidth: 128, flex: '1 1 128px' }}>
              <Select
                value={flowOptions.some((o) => o.key === flowFilter) ? flowFilter : 'all'}
                onChange={(e) => setFlowFilter(e.target.value)}
                inputProps={{ 'aria-label': t('chat.history.filterAgent') }}
              >
                <MenuItem value="all">{t('chat.history.anyAgent')}</MenuItem>
                {flowOptions.map((o) => (
                  <MenuItem key={o.key} value={o.key}>{o.label}</MenuItem>
                ))}
              </Select>
            </FormControl>
            <FormControl size="small" sx={{ minWidth: 128, flex: '1 1 128px' }}>
              <Select
                value={originFilter}
                onChange={(e) => setOriginFilter(e.target.value as OriginFilter)}
                inputProps={{ 'aria-label': t('chat.history.filterOrigin') }}
              >
                {ORIGIN_FILTER_OPTIONS.map((option) => (
                  <MenuItem key={option} value={option}>{originFilterLabel(option)}</MenuItem>
                ))}
              </Select>
            </FormControl>
            <FormControl size="small" sx={{ minWidth: 128, flex: '1 1 128px' }}>
              <Select
                value={dateFilter}
                onChange={(e) => setDateFilter(e.target.value as DateFilter)}
                inputProps={{ 'aria-label': t('chat.history.filterDate') }}
              >
                {DATE_OPTIONS.map((option) => (
                  <MenuItem key={option} value={option}>{dateLabel(option)}</MenuItem>
                ))}
              </Select>
            </FormControl>
          </Box>
        </Collapse>
        {(searchActive || activeFilterCount > 0) && (
          <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <Typography variant="caption" color="text.secondary">
              {searchPending || isSearching
                ? t('chat.history.searching')
                : searchFailed
                  ? t('chat.history.searchFailed')
                  : t('chat.history.matchCount', { shown: matchCount, total: totalCount })}
              {isIncomplete && ` · ${t('chat.history.readingOlder')}`}
            </Typography>
            <Button
              size="small"
              onClick={() => {
                setSearch('');
                setStatusFilter('all');
                setFlowFilter('all');
                setOriginFilter('all');
                setDateFilter('all');
              }}
            >
              {t('chat.history.clearFilters')}
            </Button>
          </Box>
        )}
      </Box>

      <Divider />

      {showHierarchyControls && (
        <Box
          sx={{
            px: 1.25,
            py: 0.25,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 1,
            '& .MuiButton-root': { minHeight: 24, py: 0, fontSize: '0.7rem' },
          }}
        >
          <Typography variant="caption" color="text.secondary" sx={{ fontWeight: 700 }}>
            {t('chat.chain.hierarchy')}
          </Typography>
          <Box sx={{ display: 'flex', gap: 0.5 }}>
            <Button
              size="small"
              startIcon={<UnfoldMoreRoundedIcon />}
              onClick={() => setAllHierarchyExpanded(true)}
            >
              {t('chat.chain.expandAll')}
            </Button>
            <Button
              size="small"
              startIcon={<UnfoldLessRoundedIcon />}
              onClick={() => setAllHierarchyExpanded(false)}
            >
              {t('chat.chain.collapseAll')}
            </Button>
          </Box>
        </Box>
      )}

      <List
        ref={listRef}
        aria-label={t('chat.history.title')}
        aria-busy={searchPending || isSearching || isLoadingMoreSearch}
        sx={{
          overflow: 'auto',
          flex: 1,
          px: 0.75,
          py: 0.5,
          scrollbarGutter: 'stable',
        }}
      >
        {pinnedConversations.length > 0 && !searchPending && !isSearching && (
          <Box role="group" aria-label={t('chat.history.pinned')} sx={{ mb: 0.5 }}>
            <Typography variant="overline" sx={{ display: 'flex', alignItems: 'center', gap: 0.5, px: 0.75, fontSize: '0.64rem', lineHeight: 2, color: 'text.secondary' }}>
              <PushPinRoundedIcon sx={{ fontSize: 12 }} />
              {t('chat.history.pinned')}
            </Typography>
            <ConversationTree
              nodes={pinnedChainIndex.roots}
              childrenByParent={pinnedChainIndex.childrenByParent}
              renderItem={(c) => renderConversation(c, { detached: pinnedChainIndex.detachedIds.has(c.id) })}
              expanded={expandedChains}
              onToggle={toggleChain}
            />
            {unpinnedConversations.length > 0 && <Divider sx={{ my: 0.5 }} />}
          </Box>
        )}
        {searchPending || isSearching ? (
          <ListItem sx={{ justifyContent: 'center', gap: 1, py: 3 }}>
            <CircularProgress size={18} />
            <Typography variant="body2" color="text.secondary">
              {t('chat.history.searching')}
            </Typography>
          </ListItem>
        ) : searchFailed && sourceConversations.length === 0 ? (
          <ListItem>
            <ListItemText
              primary={t('chat.history.searchFailed')}
              secondary={t('chat.history.searchFailedHelp')}
              slotProps={{ primary: { align: 'center' }, secondary: { align: 'center' } }}
            />
          </ListItem>
        ) : !searchActive && totalCount === 0 ? (
          <ListItem>
            <ListItemText
              primary={t('chat.history.empty')}
              secondary={t('chat.history.emptyHelp')}
              slotProps={{ primary: { align: 'center' }, secondary: { align: 'center' } }}
            />
          </ListItem>
        ) : matchCount === 0 ? (
          <ListItem>
            <ListItemText
              primary={t('chat.history.noMatch')}
              secondary={t('chat.history.noMatchHelp')}
              slotProps={{ primary: { align: 'center' }, secondary: { align: 'center' } }}
            />
          </ListItem>
        ) : groupMode === 'chain' ? (
          <ConversationTree
            nodes={chainIndex.roots}
            childrenByParent={chainIndex.childrenByParent}
            renderItem={(c) => renderConversation(c, { detached: chainIndex.detachedIds.has(c.id) })}
            expanded={expandedChains}
            onToggle={toggleChain}
          />
        ) : groupMode === 'none' ? (
          // NB: wrap the call — Array.map would pass the index as `opts`.
          unpinnedConversations.map((c) => renderConversation(c))
        ) : (
          groups.map((group) => {
            const collapsed = !!collapsedGroups[group.key];
            // In wave mode, each bucket nests its conversations by their runtime
            // parent chain so every execution run is its own tree node (#214).
            const waveChain = groupMode === 'wave' ? waveChainByGroup.get(group.key) : undefined;
            return (
              <Box key={group.key}>
                <ListItemButton
                  onClick={() => toggleGroup(group.key)}
                  sx={{ minHeight: 24, py: 0, px: 0.75, color: 'text.secondary', '& .MuiSvgIcon-root': { fontSize: 14 } }}
                >
                  {collapsed ? <ExpandMoreIcon fontSize="small" /> : <ExpandLessIcon fontSize="small" />}
                  <Typography
                    variant="overline"
                    sx={{ ml: 0.5, flex: 1, fontSize: '0.64rem', lineHeight: 2 }}
                    noWrap
                  >
                    {group.label}
                  </Typography>
                  <Typography component="span" sx={{ fontSize: '0.66rem' }}>{group.items.length}</Typography>
                </ListItemButton>
                <Collapse in={!collapsed} timeout="auto" unmountOnExit>
                  {waveChain ? (
                    <ConversationTree
                      nodes={waveChain.roots}
                      childrenByParent={waveChain.childrenByParent}
                      renderItem={(c) => renderConversation(c, { detached: waveChain.detachedIds.has(c.id) })}
                      expanded={expandedChains}
                      onToggle={toggleChain}
                    />
                  ) : (
                    group.items.map((c) => renderConversation(c))
                  )}
                </Collapse>
              </Box>
            );
          })
        )}
        {searchActive && currentSearchPage?.hasMore && (
          <Box sx={{ display: 'flex', justifyContent: 'center', py: 1.5 }}>
            <Button
              size="small"
              variant="outlined"
              disabled={isLoadingMoreSearch}
              startIcon={isLoadingMoreSearch ? <CircularProgress size={14} /> : undefined}
              onClick={() => void loadMoreSearchResults()}
            >
              {t('chat.history.loadMore')}
            </Button>
          </Box>
        )}
        {!searchActive && hasMoreConversations && onLoadMore && (
          <Box sx={{ display: 'flex', justifyContent: 'center', py: 1.5 }}>
            <Button
              size="small"
              variant="outlined"
              disabled={isLoadingMore}
              startIcon={isLoadingMore ? <CircularProgress size={14} /> : undefined}
              onClick={() => void onLoadMore()}
            >
              {t('chat.history.loadMore')}
            </Button>
          </Box>
        )}
      </List>

      <Dialog
        open={deleteFamilyDialog.open}
        onClose={() => setDeleteFamilyDialog((previous) => ({ ...previous, open: false }))}
        aria-labelledby="delete-family-dialog-title"
      >
        <DialogTitle id="delete-family-dialog-title">
          {t('chat.history.deleteFamilyTitle')}
        </DialogTitle>
        <DialogContent>
          <DialogContentText>
            {deleteFamilyDialog.lookupFailed
              ? t('chat.history.deleteFamilyLookupFailed')
              : t('chat.history.deleteFamilyQuestion', {
                  title: deleteFamilyDialog.parent?.title ?? '',
                  count: deleteFamilyDialog.descendantIds.length,
                })}
          </DialogContentText>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setDeleteFamilyDialog((previous) => ({ ...previous, open: false }))}>
            {t('common.cancel')}
          </Button>
          {!deleteFamilyDialog.lookupFailed && deleteFamilyDialog.parent && (
            <>
              <Button
                color="error"
                onClick={() => {
                  const parentId = deleteFamilyDialog.parent!.id;
                  setDeleteFamilyDialog((previous) => ({ ...previous, open: false }));
                  void onDeleteConversation(parentId);
                }}
              >
                {t('chat.history.deleteParentOnly')}
              </Button>
              <Button
                variant="contained"
                color="error"
                onClick={() => {
                  const ids = [deleteFamilyDialog.parent!.id, ...deleteFamilyDialog.descendantIds];
                  setDeleteFamilyDialog((previous) => ({ ...previous, open: false }));
                  void onBulkDelete(ids);
                }}
              >
                {t('chat.history.deleteFamilyAction', { count: deleteFamilyDialog.descendantIds.length })}
              </Button>
            </>
          )}
        </DialogActions>
      </Dialog>

      <Dialog
        open={bulkDeleteDialog.open}
        onClose={() => setBulkDeleteDialog(prev => ({ ...prev, open: false }))}
        aria-labelledby="bulk-delete-dialog-title"
      >
        <DialogTitle id="bulk-delete-dialog-title">{t('chat.history.confirmDelete')}</DialogTitle>
        <DialogContent>
          <DialogContentText>
            {bulkDeleteDialog.label} {t('chat.history.cannotUndo')}
          </DialogContentText>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setBulkDeleteDialog(prev => ({ ...prev, open: false }))}>
            {t('common.cancel')}
          </Button>
          <Button
            color="error"
            onClick={async () => {
              setBulkDeleteDialog(prev => ({ ...prev, open: false }));
              await onBulkDelete(bulkDeleteDialog.ids);
            }}
            autoFocus
          >
            {t('chat.history.deleteAction')}
          </Button>
        </DialogActions>
      </Dialog>
    </>
  );
};

// The parent chat updates on every streamed message/debug event. Keeping this
// subtree memoized prevents rebuilding and reconciling the entire sidebar when
// its summaries and controls have not changed.
export default React.memo(ChatHistory);
