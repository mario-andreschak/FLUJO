"use client";

import React, { useEffect, useImperativeHandle, useMemo, useState, useRef } from 'react';
import { createLogger } from '@/utils/logger';
import { transcribe } from '@/frontend/services/transcription';
import { useStorage } from '@/frontend/contexts/StorageContext';
import { ticketDraftStorageKey } from '@/frontend/utils/workspaceContentKeys';

const log = createLogger('frontend/components/Chat/ChatInput');
import {
  Box, 
  TextField, 
  IconButton, 
  Paper, 
  Tooltip, 
  CircularProgress,
  Dialog,
  DialogTitle,
  DialogContent,
  DialogActions,
  Button,
  Typography,
  FormControlLabel, // Added for checkbox
  Checkbox, // Added for checkbox
  Chip,
  Drawer,
  alpha,
  useTheme,
  useMediaQuery,
} from '@mui/material';
import AskFlujoButton from '@/frontend/components/AskFlujo/AskFlujoButton';
import BugReportButton from '@/frontend/components/BugReport/BugReportButton';
import SendIcon from '@mui/icons-material/Send';
import AttachFileIcon from '@mui/icons-material/AttachFile';
import MicIcon from '@mui/icons-material/Mic';
import CloseIcon from '@mui/icons-material/Close';
import AccountTreeIcon from '@mui/icons-material/AccountTree';
import CheckIcon from '@mui/icons-material/Check';
import TuneIcon from '@mui/icons-material/Tune';
import BugReportIcon from '@mui/icons-material/BugReport';
import FlowNodePicker from './FlowNodePicker';
import { v4 as uuidv4 } from 'uuid';
import type { Attachment } from '@/shared/chatAttachments/apiContent';
import { filesToAttachments, pendingAttachment, resolveIntakeLimits } from './attachmentIntake';
import { attachmentStatusText } from './attachmentStatus';
import { discardUpload } from '@/frontend/utils/uploadInParts';
import { isNameOnlyNote } from '@/shared/chatAttachments/limits';
import GlobalReferenceEditor, { GlobalReferenceEditorRef } from '@/frontend/components/shared/GlobalReferenceEditor';
import { mcpService } from '@/frontend/services/mcp';
import {
  createPromptReferenceSuggestion,
  PromptReferenceSuggestion,
  encodeDynamicReference,
} from '@/utils/shared/promptRefs';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { PointerDragShield, usePointerDrag } from './floatingPanel';
import { useKeyedState } from './hooks/useKeyedState';
import { useProjectChanges } from '@/frontend/hooks/useProjects';
import { useInterval } from '@/frontend/hooks/timing';
import {
  SLASH_COMMANDS,
  describeSlashCommand,
  filterSlashCommands,
  findSlashQuery,
  literalSlashText,
  parseSlashCommand,
  type SlashCommandHost,
  type SlashCommandNotice,
  type SlashCommandSpec,
} from './slashCommands';
import SlashCommandMenu, { SLASH_MENU_ID, SlashCommandNoticeBanner, slashOptionId } from './SlashCommandMenu';
import { ActionIcon } from '@/frontend/components/shared/actionIcons';

/** "ultracode" in a typed message turns workflows on for that message (#1706). */
const ULTRACODE_HIGHLIGHT = /\bultracode\b/gi;

const COMPOSER_HEIGHT_KEY = 'flujo-chat-composer-height';
const MIN_EDITOR_HEIGHT = 24;

function readSavedComposerHeight(): number | null {
  try {
    const saved = Number(window.localStorage.getItem(COMPOSER_HEIGHT_KEY));
    return Number.isFinite(saved) && saved >= MIN_EDITOR_HEIGHT ? saved : null;
  } catch {
    return null; // Resizing still works when browser storage is unavailable.
  }
}

// Agent tickets (#379): "Ask FLUJO" on a dashboard ticket card routes here and
// hands over a one-shot composer draft through sessionStorage. The composer
// starts with it, and clears it once it has mounted, so a later reload starts empty.
function readTicketDraft(): string {
  try {
    return sessionStorage.getItem(ticketDraftStorageKey()) ?? '';
  } catch (error) {
    log.debug('Could not read ticket draft from sessionStorage', { error });
    return '';
  }
}

export interface ChatInputHandle {
  /** Puts a message that could not be sent back into the box, before what is there by now. */
  giveBack: (content: string, attachments: Attachment[]) => void;
}

interface ChatInputProps {
  ref?: React.Ref<ChatInputHandle>;
  onSendMessage: (content: string, attachments: Attachment[]) => void;
  resizable?: boolean;
  resizeContainerRef?: React.RefObject<HTMLElement | null>;
  disabled?: boolean;
  placeholder?: string;
  // Add callback and state for the approval toggle
  requireApproval?: boolean;
  onRequireApprovalChange?: (checked: boolean) => void;
  /**
   * Whether "Require tool approvals" can be changed. Defaults to `disabled`.
   * The chat keeps it usable while a card waits or the debugger pauses: a
   * change then applies to the next batch (#1284).
   */
  approvalSettingDisabled?: boolean;
  /**
   * THE debugger control (one button, not two).
   *
   * There used to be a "Run in debugger" checkbox here AND an "Attach debugger"
   * button floating in the live-run indicator, which forced the user to pick
   * the right one depending on whether a run happened to be in flight. This is
   * now a single toggle: pressing it opens the debugger panel immediately and
   * the chat container decides whether that means "arm the next run" or
   * "attach to the running one". Pressing it again closes/detaches.
   */
  debuggerOpen?: boolean;
  onToggleDebugger?: () => void;
  // Node picker: nodes of the conversation's flow, the node the next message
  // will resume on, whether that node is a manual pick, and the pick callback
  // (null = back to automatic).
  availableNodes?: { id: string; label: string }[];
  /** Full flow definition, pre-rendered by the visual node picker. */
  flow?: import('@/shared/types/flow').Flow | null;
  currentNodeId?: string | null;
  nodeOverrideActive?: boolean;
  onSelectNode?: (nodeId: string | null) => void;
  // Edit mode: when set, the input edits an existing message (content + its
  // process node) instead of composing a new one. Editing happens here rather
  // than inline in the bubble.
  editing?: { messageId: string; content: string; nodeId: string | null } | null;
  onEditingContentChange?: (content: string) => void;
  onEditingNodeChange?: (nodeId: string | null) => void;
  onSaveEdit?: () => void;
  onCancelEdit?: () => void;
  /**
   * The chat's project control (folder · branch · worktree). Rendered at the
   * start of the run options row, or in the phone run-options sheet.
   */
  projectControl?: React.ReactNode;
  /**
   * Quick Chat model & generation-parameter controls (model, effort, thinking,
   * priority, creativity, max tokens). Rendered in the run options row or phone sheet.
   */
  modelControl?: React.ReactNode;
  /** Highlights the mobile run-options button when any model override is active. */
  modelControlActive?: boolean;
  /** Slash commands ("/goal", "/compact", …). Without it a leading "/" is plain text. */
  slashCommands?: SlashCommandHost;
  /** The chat on screen; a command's answer shows only in the chat it belongs to. */
  slashNoticeKey?: string | null;
  /** The chat on screen; the "@" list offers the files of its project. */
  conversationId?: string | null;
}

const ChatInput: React.FC<ChatInputProps> = ({
  ref,
  onSendMessage,
  resizable = false,
  resizeContainerRef,
  disabled = false,
  placeholder,
  requireApproval = false,
  onRequireApprovalChange,
  approvalSettingDisabled,
  debuggerOpen = false,
  onToggleDebugger,
  availableNodes = [],
  flow = null,
  currentNodeId = null,
  nodeOverrideActive = false,
  onSelectNode,
  editing = null,
  onEditingContentChange,
  onEditingNodeChange,
  onSaveEdit,
  onCancelEdit,
  projectControl,
  modelControl,
  modelControlActive = false,
  slashCommands,
  slashNoticeKey = null,
  conversationId,
}) => {
  const { t, tp, formatNumber } = useI18n();
  const theme = useTheme();
  const isPhoneLayout = useMediaQuery(theme.breakpoints.down('sm'), { noSsr: true });
  const { settings, globalEnvVars } = useStorage();
  const globalNames = useMemo(
    () => Object.entries(globalEnvVars)
      .filter(([, entry]) => !entry.metadata?.isSecret)
      .map(([name]) => name)
      .sort((a, b) => a.localeCompare(b)),
    [globalEnvVars],
  );
  const [message, setMessage] = useState(readTicketDraft);
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const attachmentsPending = attachments.some(attachment => attachment.pending);
  useImperativeHandle(ref, () => ({
    giveBack: (content, files) => {
      setMessage(current => [content, current].filter(text => text.trim()).join('\n\n'));
      setAttachments(current => [...files, ...current]);
    },
  }), []);
  const composerRef = useRef<HTMLDivElement>(null);
  const [preferredEditorHeight, setPreferredEditorHeight] = useState<number | null>(readSavedComposerHeight);
  const [editorMetrics, setEditorMetrics] = useState({ height: MIN_EDITOR_HEIGHT, maxHeight: 240 });
  const { activeCursor, startPointerDrag } = usePointerDrag();
  const editorHeight = resizable && preferredEditorHeight !== null
    ? Math.min(editorMetrics.maxHeight, Math.max(MIN_EDITOR_HEIGHT, preferredEditorHeight))
    : undefined;

  useEffect(() => {
    if (!resizable) return;
    const composer = composerRef.current;
    const editor = composer?.querySelector<HTMLElement>('.global-reference-editable');
    if (!composer || !editor) return;
    const container = resizeContainerRef?.current;
    const measure = () => {
      const height = editor.getBoundingClientRect().height;
      const viewportHeight = window.visualViewport?.height ?? window.innerHeight;
      const availableHeight = Math.min(container?.clientHeight ?? viewportHeight, viewportHeight);
      const chromeHeight = composer.getBoundingClientRect().height - height;
      // Leave room for the conversation, including when the phone keyboard opens.
      const maxHeight = Math.max(MIN_EDITOR_HEIGHT, Math.floor(availableHeight * 0.6 - chromeHeight));
      setEditorMetrics(current => current.height === height && current.maxHeight === maxHeight
        ? current
        : { height, maxHeight });
    };
    measure();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    observer?.observe(composer);
    if (container) observer?.observe(container);
    window.addEventListener('resize', measure);
    window.visualViewport?.addEventListener('resize', measure);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', measure);
      window.visualViewport?.removeEventListener('resize', measure);
    };
  }, [resizable, resizeContainerRef]);

  const resizeEditor = (height: number) => {
    const next = Math.round(Math.min(editorMetrics.maxHeight, Math.max(MIN_EDITOR_HEIGHT, height)));
    setPreferredEditorHeight(next);
    try { window.localStorage.setItem(COMPOSER_HEIGHT_KEY, String(next)); } catch { /* Optional preference. */ }
  };

  const resetEditorHeight = () => {
    setPreferredEditorHeight(null);
    try { window.localStorage.removeItem(COMPOSER_HEIGHT_KEY); } catch { /* Optional preference. */ }
  };

  useEffect(() => {
    try {
      sessionStorage.removeItem(ticketDraftStorageKey());
    } catch (error) {
      log.debug('Could not clear ticket draft from sessionStorage', { error });
    }
  }, []);
  const [isRecording, setIsRecording] = useState(false);
  const [recordingTime, setRecordingTime] = useState(0);
  // The recording clock ticks while recording.
  useInterval(() => setRecordingTime((previous) => previous + 1), isRecording ? 1000 : null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const editorRef = useRef<GlobalReferenceEditorRef>(null);
  const dragDepthRef = useRef(0);
  const [isDraggingFiles, setIsDraggingFiles] = useState(false);
  
  // For audio recording
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const recordingStreamRef = useRef<MediaStream | null>(null);
  const transcriptionAbortRef = useRef<AbortController | null>(null);
  const pendingAudioBlobRef = useRef<Blob | null>(null);
  // Whether a recording can be sent for transcription again; the blob itself stays out of render.
  const [hasPendingAudio, setHasPendingAudio] = useState(false);
  const rememberPendingAudio = (blob: Blob | null) => {
    pendingAudioBlobRef.current = blob;
    setHasPendingAudio(blob !== null);
  };
  const recordingAttemptRef = useRef(0);
  const mountedRef = useRef(true);
  const audioChunksRef = useRef<Blob[]>([]);

  useEffect(() => {
    mountedRef.current = true;

    return () => {
      mountedRef.current = false;
      recordingAttemptRef.current += 1;

      const recorder = mediaRecorderRef.current;
      mediaRecorderRef.current = null;
      if (recorder && recorder.state !== 'inactive') {
        recorder.onstop = null;
        recorder.onerror = null;
        try {
          recorder.stop();
        } catch (error) {
          log.debug('Media recorder was already stopped', { error });
        }
      }

      transcriptionAbortRef.current?.abort();
      transcriptionAbortRef.current = null;
      pendingAudioBlobRef.current = null;

      recordingStreamRef.current?.getTracks().forEach((track) => track.stop());
      recordingStreamRef.current = null;
    };
  }, []);
  
  // Visual node picker (modal) open state.
  const [pickerOpen, setPickerOpen] = useState(false);
  const [mobileOptionsOpen, setMobileOptionsOpen] = useState(false);

  // Editing an existing message vs. composing a new one. In edit mode the text
  // and picked node come from the parent; otherwise from local state.
  const isEditing = !!editing;
  const pickerSelectedId = isEditing ? (editing?.nodeId ?? null) : currentNodeId;
  const nodeLabelFor = (id: string | null) =>
    availableNodes.find(n => n.id === id)?.label
    || (id ? `${id.substring(0, 6)}...` : t('chat.input.startNode'));
  const currentNodeLabel = nodeLabelFor(pickerSelectedId);
  const hasRunOptions = !!projectControl || !!modelControl || !!onRequireApprovalChange || !!onToggleDebugger || ((!!onSelectNode || isEditing) && availableNodes.length > 0);
  const hasActiveRunOption = requireApproval || debuggerOpen || nodeOverrideActive || modelControlActive;
  const handlePickNode = (nodeId: string | null) => {
    if (isEditing) onEditingNodeChange?.(nodeId);
    else onSelectNode?.(nodeId);
  };

  // The MCP servers wired to the process node the next message goes to, and the
  // tools and resources each one allows.
  const referenceContexts = useMemo(() => {
    if (!flow) return [];
    const startNode = flow.nodes.find((candidate) => (candidate.data?.type ?? candidate.type) === 'start');
    const startTargetId = startNode
      ? flow.edges.find((edge) => edge.source === startNode.id && edge.data?.edgeType !== 'mcp')?.target
      : undefined;
    const processNodeId = pickerSelectedId
      ?? startTargetId
      ?? flow.nodes.find((candidate) => (candidate.data?.type ?? candidate.type) === 'process')?.id;
    if (!processNodeId) return [];

    const mcpNodeIds = new Set(flow.edges
      .filter((edge) => edge.data?.edgeType === 'mcp'
        && (edge.source === processNodeId || edge.target === processNodeId))
      .map((edge) => edge.source === processNodeId ? edge.target : edge.source));
    return flow.nodes
      .filter((candidate) => (candidate.data?.type ?? candidate.type) === 'mcp' && mcpNodeIds.has(candidate.id))
      .map((candidate) => ({
        server: candidate.data.properties?.boundServer as string | undefined,
        enabledTools: Array.isArray(candidate.data.properties?.enabledTools)
          ? candidate.data.properties.enabledTools.filter((tool): tool is string => typeof tool === 'string')
          : [],
        enabledResources: candidate.data.properties?.enabledResources as string[] | 'all' | undefined,
      }))
      .filter((context): context is {
        server: string;
        enabledTools: string[];
        enabledResources: string[] | 'all' | undefined;
      } => !!context.server);
  }, [flow, pickerSelectedId]);
  const projectChanges = useProjectChanges();
  const referenceContextsKey = JSON.stringify([conversationId, projectChanges, referenceContexts]);
  const [referenceSuggestions, setReferenceSuggestions] = useKeyedState<PromptReferenceSuggestion[]>(
    referenceContextsKey,
    [],
  );
  const editorSuggestions = useMemo<PromptReferenceSuggestion[]>(() => [
    ...referenceSuggestions,
    ...(flow?.nodes ?? []).map(node => ({
      kind: 'mention' as const, server: '', name: node.id,
      label: node.data?.label || node.id, value: encodeDynamicReference('node', node.id),
      description: node.data?.description || node.id, category: 'node' as const,
    })),
  ], [flow, referenceSuggestions]);

  useEffect(() => {
    if (referenceContexts.length === 0) return undefined;
    let cancelled = false;
    void Promise.all(referenceContexts.map(async ({ server, enabledTools: enabledToolNames, enabledResources }) => {
      const enabledTools = new Set(enabledToolNames);
      const suggestions: PromptReferenceSuggestion[] = [];
      try {
        const result = await mcpService.listServerTools(server);
        for (const tool of result.tools ?? []) {
          if (!tool?.name || !enabledTools.has(tool.name)) continue;
          suggestions.push(createPromptReferenceSuggestion(
            { kind: 'tool', server, name: tool.name },
            tool.name,
            tool.description || server,
          ));
        }
      } catch (error) {
        log.warn(`Failed to load chat @ tool suggestions for ${server}`, error);
      }
      try {
        const result = await mcpService.listServerResources(server, conversationId);
        const isResourceEnabled = (uri: string) => enabledResources === undefined
          || enabledResources === 'all'
          || enabledResources.includes(uri);
        for (const resource of result.resources ?? []) {
          if (!isResourceEnabled(resource.uri)) continue;
          suggestions.push(createPromptReferenceSuggestion(
            { kind: 'resource', server, name: resource.uri },
            resource.name || resource.uri,
            resource.description || `${server} · ${resource.uri}`,
          ));
        }
        for (const resource of result.resourceTemplates ?? []) {
          if (!isResourceEnabled(resource.uriTemplate)) continue;
          suggestions.push(createPromptReferenceSuggestion(
            { kind: 'resource', server, name: resource.uriTemplate },
            resource.name || resource.uriTemplate,
            resource.description || `${server} · ${resource.uriTemplate}`,
          ));
        }
      } catch (error) {
        log.warn(`Failed to load chat @ resource suggestions for ${server}`, error);
      }
      return suggestions;
    })).then((groups) => {
      if (!cancelled) setReferenceSuggestions(groups.flat());
    });

    return () => { cancelled = true; };
  }, [referenceContextsKey]);

  // Dialog state
  const [dialogOpen, setDialogOpen] = useState(false);
  const [dialogContent, setDialogContent] = useState('');
  const [dialogTitle, setDialogTitle] = useState('');
  const [dialogType, setDialogType] = useState<'document' | 'audio'>('document');
  const [pendingAudioDataUrl, setPendingAudioDataUrl] = useState<string | null>(null);
  const [pendingAudioMimeType, setPendingAudioMimeType] = useState<string | undefined>();
  const [isProcessing, setIsProcessing] = useState(false);
  
  // Transcription state
  const [transcriptionProgress, setTranscriptionProgress] = useState(0);
  const [transcriptionStatus, setTranscriptionStatus] = useState('');
  const [transcriptionState, setTranscriptionState] = useState<
    'idle' | 'processing' | 'success' | 'empty' | 'error' | 'disabled' | 'cancelled'
  >('idle');
  
  // Slash commands (#1225): "/" plus a word opens the command menu. A known
  // command runs instead of being sent; anything else is sent as typed.
  const slashEnabled = Boolean(slashCommands) && !isEditing;
  const [slashNotice, setSlashNotice] = useState<{ notice: SlashCommandNotice; key: string | null } | null>(null);
  const [slashIndex, setSlashIndex] = useState(0);
  const [slashDismissedText, setSlashDismissedText] = useState<string | null>(null);
  const slashQuery = slashEnabled ? findSlashQuery(message) : null;
  const slashMatches = useMemo<SlashCommandSpec[]>(() => {
    if (slashQuery === null || !slashCommands) return [];
    const available = (slashCommands.commands ?? SLASH_COMMANDS).filter(command => slashCommands.availability(command.id).available);
    return filterSlashCommands(available, slashQuery, command => describeSlashCommand(command, t));
  }, [slashCommands, slashQuery, t]);
  const slashMenuOpen = slashQuery !== null && slashDismissedText !== message;
  const unavailableSlash = slashCommands && slashQuery && slashMatches.length === 0
    ? (slashCommands.commands ?? SLASH_COMMANDS).find(command => command.name === slashQuery)
    : undefined;
  const unavailableSlashState = unavailableSlash ? slashCommands?.availability(unavailableSlash.id) : undefined;
  const slashEmptyText = unavailableSlashState && !unavailableSlashState.available ? unavailableSlashState.reason : undefined;
  const activeSlashIndex = Math.min(slashIndex, Math.max(0, slashMatches.length - 1));
  const pendingSlashCommand = slashEnabled ? parseSlashCommand(message, slashCommands?.commands ?? SLASH_COMMANDS) : null;
  const visibleSlashNotice = slashNotice && slashNotice.key === slashNoticeKey ? slashNotice.notice : null;

  // Handle text input change (routes to the parent while editing).
  const handleMessageChange = (value: string) => {
    if (isEditing) onEditingContentChange?.(value);
    else {
      setMessage(value);
      setSlashIndex(0);
    }
  };

  // Save the in-progress edit (only when there's content).
  const handleSaveEdit = () => {
    if (editing && editing.content.trim()) onSaveEdit?.();
  };

  const runSlashCommand = async (command: SlashCommandSpec, args: string) => {
    if (!slashCommands) return;
    const startedIn = slashNoticeKey;
    const allowed = slashCommands.availability(command.id);
    if (!allowed.available) {
      // Explain why, and keep the text so it can still be edited or sent.
      setSlashNotice({ notice: { tone: 'warning', title: `/${command.name}`, lines: [allowed.reason] }, key: startedIn });
      return;
    }
    const typed = message;
    setMessage('');
    setSlashNotice(null);
    let notice: SlashCommandNotice | null;
    try {
      notice = await slashCommands.run(command.id, args, command.name);
    } catch (error) {
      log.warn('Slash command failed', { command: command.id, error });
      notice = {
        tone: 'error',
        title: `/${command.name}`,
        lines: [t('chat.slash.failed', { error: error instanceof Error ? error.message : String(error) })],
      };
    }
    if (!mountedRef.current) return;
    if (notice) setSlashNotice({ notice, key: notice.conversationId ?? startedIn });
    // A failed command gives the typed text back instead of losing it.
    if (notice?.tone === 'error') setMessage(current => current || typed);
    editorRef.current?.focus();
  };

  const completeSlashCommand = (command: SlashCommandSpec) => {
    setMessage(`/${command.name}${command.acceptsArgs ? ' ' : ''}`);
    setSlashIndex(0);
    editorRef.current?.focus();
  };

  // Enter or a click on a menu entry: run it, or wait for its text first.
  const chooseSlashCommand = (command: SlashCommandSpec) => {
    if (command.acceptsArgs && slashQuery !== command.name) completeSlashCommand(command);
    else void runSlashCommand(command, '');
  };

  // Handle sending a message
  const handleSend = () => {
    if (pendingSlashCommand) {
      void runSlashCommand(pendingSlashCommand.command, pendingSlashCommand.args);
      return;
    }
    // The textbox stays editable while `disabled` (so the user can type ahead while a
    // conversation loads or a run is in flight), so sending is gated here instead.
    if (disabled || attachmentsPending) return;
    if (message.trim() || attachments.length > 0) {
      log.debug('Sending message', { messageLength: message.length, attachmentsCount: attachments.length });
      onSendMessage((slashEnabled ? literalSlashText(message, slashCommands?.commands ?? SLASH_COMMANDS) : null) ?? message, attachments);
      setMessage('');
      setAttachments([]);
      setSlashNotice(null);
      // Keep the caret in the composer so the user can keep typing after a send.
      editorRef.current?.focus();
    }
  };

  // Handle key press (Enter to send / save edit)
  const handleKeyPress = (e: React.KeyboardEvent) => {
    if (slashMenuOpen) {
      const selected = slashMatches[activeSlashIndex];
      if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && slashMatches.length > 0) {
        e.preventDefault();
        const step = e.key === 'ArrowDown' ? 1 : -1;
        setSlashIndex((activeSlashIndex + step + slashMatches.length) % slashMatches.length);
        return;
      }
      if (e.key === 'Tab' && !e.shiftKey && selected) {
        e.preventDefault();
        completeSlashCommand(selected);
        return;
      }
      if (e.key === 'Enter' && !e.shiftKey && selected) {
        e.preventDefault();
        chooseSlashCommand(selected);
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setSlashDismissedText(message);
        return;
      }
    }
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      if (isEditing) {
        handleSaveEdit();
      } else {
        log.debug('Enter key pressed, sending message');
        handleSend();
      }
    } else if (e.key === 'Escape' && isEditing) {
      e.preventDefault();
      onCancelEdit?.();
    }
  };

  // Every way of adding files (drop, paste, the attach button) ends here, so
  // they all accept the same formats (#1224). Each file shows a chip at once;
  // the chip fills in when the file has been read or converted.
  const addFiles = async (files: File[]) => {
    if (files.length === 0) return;
    log.debug('Adding attachment(s)', { count: files.length });
    const pendings = files.map(pendingAttachment);
    setAttachments(prev => [...prev, ...pendings]);
    const limits = await resolveIntakeLimits(settings.chatAttachments);
    await filesToAttachments(files, limits, (pendingId, attachment) => {
      if (!mountedRef.current) return;
      setAttachments(prev => prev.map(item => (item.id === pendingId ? attachment : item)));
    }, undefined, pendings);
  };

  // Pasted files (a screenshot, files copied in the file manager) become
  // attachments, and the paste is stopped so no file text lands in the
  // textbox. A paste without files is ordinary text.
  const handlePaste = (e: React.ClipboardEvent) => {
    const items = e.clipboardData?.items;
    if (!items) return;
    const files: File[] = [];
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      if (item.kind === 'file') {
        const file = item.getAsFile();
        if (file) files.push(file);
      }
    }
    if (files.length === 0) return;
    e.preventDefault();
    void addFiles(files);
  };

  // Handle file selection
  const handleFileSelect = () => {
    log.debug('File selection triggered');
    fileInputRef.current?.click();
  };

  const isFileDrag = (dataTransfer: DataTransfer) =>
    dataTransfer.files?.length > 0 || Array.from(dataTransfer.types ?? []).includes('Files');

  const handleDragEnter = (e: React.DragEvent) => {
    if (!isFileDrag(e.dataTransfer)) return;
    e.preventDefault();
    e.stopPropagation();
    if (disabled || isEditing) return;
    dragDepthRef.current += 1;
    setIsDraggingFiles(true);
  };

  const handleDragOver = (e: React.DragEvent) => {
    if (!isFileDrag(e.dataTransfer)) return;
    // Without preventDefault, browsers treat files as navigation targets and
    // never dispatch a usable drop event to the composer.
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = disabled || isEditing ? 'none' : 'copy';
  };

  const handleDragLeave = (e: React.DragEvent) => {
    if (!isFileDrag(e.dataTransfer)) return;
    e.preventDefault();
    e.stopPropagation();
    if (disabled || isEditing) return;
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) setIsDraggingFiles(false);
  };

  const handleDrop = async (e: React.DragEvent) => {
    if (!isFileDrag(e.dataTransfer)) return;
    e.preventDefault();
    e.stopPropagation();
    dragDepthRef.current = 0;
    setIsDraggingFiles(false);
    if (disabled || isEditing) return;

    void addFiles(Array.from(e.dataTransfer.files ?? []));
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? []);
    // Clear the picker so choosing the same file again still fires a change.
    if (fileInputRef.current) fileInputRef.current.value = '';
    void addFiles(files);
  };

  const readFileAsDataUrl = (file: Blob): Promise<string> =>
    new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () =>
        typeof reader.result === 'string'
          ? resolve(reader.result)
          : reject(new Error('Failed to encode file'));
      reader.onerror = () => reject(new Error('Error reading file'));
      reader.readAsDataURL(file);
    });

  const stopRecordingResources = () => {
    const stream = recordingStreamRef.current;
    recordingStreamRef.current = null;
    stream?.getTracks().forEach((track) => track.stop());
  };

  const transcribeRecording = async (audioBlob: Blob, attemptId: number) => {
    const isCurrentAttempt = () =>
      mountedRef.current && recordingAttemptRef.current === attemptId;

    if (!isCurrentAttempt()) return;

    if (settings?.speech?.enabled === false) {
      setTranscriptionStatus(t('chat.input.speechDisabled'));
      setTranscriptionState('disabled');
      setIsProcessing(false);
      return;
    }

    const modelId = settings?.speech?.transcriptionModelId;
    if (!modelId) {
      setTranscriptionStatus(t('chat.input.transcriptionModelMissing'));
      setTranscriptionState('error');
      setIsProcessing(false);
      return;
    }

    transcriptionAbortRef.current?.abort();
    const controller = new AbortController();
    transcriptionAbortRef.current = controller;
    setDialogContent('');
    setTranscriptionProgress(0);
    setTranscriptionStatus(t('chat.input.transcriptionUploading'));
    setTranscriptionState('processing');
    setIsProcessing(true);

    try {
      const result = await transcribe(audioBlob, {
        modelId,
        language: settings?.speech?.language || navigator.language,
        signal: controller.signal,
        onProgress: (progress) => {
          if (isCurrentAttempt()) setTranscriptionProgress(progress);
        },
      });
      if (!isCurrentAttempt()) return;

      const transcript = result.text.trim();
      if (result.success && transcript) {
        setDialogContent(transcript);
        setTranscriptionProgress(100);
        setTranscriptionStatus(t('chat.input.transcriptionCompleted'));
        setTranscriptionState('success');
        log.debug('Prerecorded audio transcription completed', {
          textLength: transcript.length,
        });
      } else if (result.code === 'empty-transcript') {
        setTranscriptionStatus(t('chat.input.noTranscript'));
        setTranscriptionState('empty');
        log.warn('The transcription provider returned no speech');
      } else if (result.code === 'cancelled') {
        setTranscriptionStatus('');
        setTranscriptionState('cancelled');
      } else {
        setTranscriptionStatus(
          t('chat.input.transcriptionFailed', {
            error: result.error || t('chat.input.transcriptionUnavailable'),
          }),
        );
        setTranscriptionState('error');
      }
    } catch (error) {
      if (!isCurrentAttempt()) return;
      const message = error instanceof Error ? error.message : String(error);
      log.error('Error handling prerecorded audio transcription', { error });
      setDialogContent('');
      setTranscriptionStatus(
        t('chat.input.transcriptionFailed', { error: message }),
      );
      setTranscriptionState('error');
    } finally {
      if (isCurrentAttempt()) {
        if (transcriptionAbortRef.current === controller) {
          transcriptionAbortRef.current = null;
        }
        setIsProcessing(false);
      }
    }
  };

  // Start audio recording
  const startRecording = async () => {
    if (
      isProcessing ||
      mediaRecorderRef.current ||
      recordingStreamRef.current
    ) {
      log.debug('Ignoring recording request while audio is being finalized');
      return;
    }

    log.debug('Starting audio recording');
    const attemptId = ++recordingAttemptRef.current;

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (!mountedRef.current || recordingAttemptRef.current !== attemptId) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }

      log.debug('Audio stream obtained successfully');
      recordingStreamRef.current = stream;
      rememberPendingAudio(null);
      audioChunksRef.current = [];

      // Prefer formats accepted directly by OpenAI-compatible transcription
      // endpoints. Chrome normally selects WebM/Opus; Safari can use MP4.
      const supportedMimeTypes = [
        'audio/webm;codecs=opus',
        'audio/webm',
        'audio/mp4',
        'audio/ogg;codecs=opus',
      ];
      const recorderMimeType = typeof MediaRecorder.isTypeSupported === 'function'
        ? supportedMimeTypes.find((mimeType) => MediaRecorder.isTypeSupported(mimeType))
        : undefined;

      let mediaRecorder: MediaRecorder;
      try {
        mediaRecorder = recorderMimeType
          ? new MediaRecorder(stream, { mimeType: recorderMimeType })
          : new MediaRecorder(stream);
      } catch (error) {
        if (!recorderMimeType) throw error;
        log.warn('Preferred recorder MIME type failed; using browser default', {
          mimeType: recorderMimeType,
          error,
        });
        mediaRecorder = new MediaRecorder(stream);
      }
      mediaRecorderRef.current = mediaRecorder;

      mediaRecorder.ondataavailable = (event) => {
        if (event.data.size > 0) {
          audioChunksRef.current.push(event.data);
        }
      };

      mediaRecorder.onerror = (event) => {
        const recorderError = 'error' in event && event.error instanceof Error
          ? event.error
          : new Error('MediaRecorder failed');
        stopRecordingResources();
        mediaRecorder.onstop = null;
        if (mediaRecorder.state !== 'inactive') {
          try {
            mediaRecorder.stop();
          } catch (error) {
            log.debug('Media recorder was already stopped after an error', {
              error,
            });
          }
        }
        if (mediaRecorderRef.current === mediaRecorder) {
          mediaRecorderRef.current = null;
        }
        if (
          mountedRef.current &&
          recordingAttemptRef.current === attemptId
        ) {
          recordingAttemptRef.current += 1;
          setRecordingTime(0);
          setIsRecording(false);
          setIsProcessing(false);
          log.error('Media recorder failed', { error: recorderError });
          alert(t('chat.input.audioFailed', {
            error: recorderError.message,
          }));
        }
      };

      mediaRecorder.onstop = async () => {
        // Release the microphone before FileReader or any remote request starts.
        stopRecordingResources();
        if (mediaRecorderRef.current === mediaRecorder) {
          mediaRecorderRef.current = null;
        }

        const isCurrentAttempt = () =>
          mountedRef.current && recordingAttemptRef.current === attemptId;
        const recordedMime =
          mediaRecorder.mimeType ||
          audioChunksRef.current[0]?.type ||
          recorderMimeType ||
          'audio/webm';
        const audioBlob = new Blob(audioChunksRef.current, { type: recordedMime });

        if (!isCurrentAttempt()) return;

        setDialogTitle(t('chat.input.audioRecording'));
        setDialogType('audio');
        setPendingAudioDataUrl(null);
        setPendingAudioMimeType(recordedMime);
        setDialogContent('');
        setTranscriptionProgress(0);
        setTranscriptionStatus(t('chat.input.initializingTranscription'));
        setTranscriptionState('processing');
        setIsProcessing(true);
        setDialogOpen(true);

        if (audioBlob.size === 0) {
          rememberPendingAudio(null);
          setPendingAudioMimeType(undefined);
          setTranscriptionStatus(t('chat.input.noAudioData'));
          setTranscriptionState('error');
          setIsProcessing(false);
          return;
        }

        rememberPendingAudio(audioBlob);

        try {
          const audioDataUrl = await readFileAsDataUrl(audioBlob);
          if (!isCurrentAttempt()) return;
          setPendingAudioDataUrl(audioDataUrl);
          await transcribeRecording(audioBlob, attemptId);
        } catch (error) {
          if (!isCurrentAttempt()) return;
          const message = error instanceof Error ? error.message : String(error);
          log.error('Could not prepare the recorded audio', { error });
          setTranscriptionStatus(
            t('chat.input.audioFailed', { error: message }),
          );
          setTranscriptionState('error');
          setIsProcessing(false);
        }
      };

      mediaRecorder.start();
      setIsRecording(true);
    } catch (error) {
      if (!mountedRef.current || recordingAttemptRef.current !== attemptId) return;

      recordingAttemptRef.current += 1;
      stopRecordingResources();
      mediaRecorderRef.current = null;
      setIsRecording(false);
      setIsProcessing(false);
      log.error('Error starting recording:', error);
      alert(t('chat.input.microphoneFailed'));
    }
  };

  // Stop audio recording
  const stopRecording = () => {
    log.debug('Stopping audio recording');
    const mediaRecorder = mediaRecorderRef.current;
    if (mediaRecorder && mediaRecorder.state !== 'inactive') {
      setIsProcessing(true);
      try {
        mediaRecorder.stop();
      } catch (error) {
        log.error('Could not stop media recorder', { error });
        if (mediaRecorderRef.current === mediaRecorder) {
          mediaRecorderRef.current = null;
        }
        setIsProcessing(false);
        alert(t('chat.input.audioFailed', {
          error: error instanceof Error ? error.message : String(error),
        }));
      } finally {
        stopRecordingResources();
        setIsRecording(false);
        setRecordingTime(0);
      }
    }
  };
  

  // Format recording time
  const formatRecordingTime = (seconds: number) => {
    const mins = Math.floor(seconds / 60);
    const secs = seconds % 60;
    return `${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
  };
  
  const handleRetryTranscription = () => {
    const audioBlob = pendingAudioBlobRef.current;
    if (!audioBlob) return;

    const attemptId = ++recordingAttemptRef.current;
    void transcribeRecording(audioBlob, attemptId);
  };

  const handleCloseDialog = () => {
    if (dialogType === 'audio') {
      recordingAttemptRef.current += 1;
      transcriptionAbortRef.current?.abort();
      transcriptionAbortRef.current = null;
      rememberPendingAudio(null);
      stopRecordingResources();
      setIsProcessing(false);
      setTranscriptionState('cancelled');
      setPendingAudioDataUrl(null);
      setPendingAudioMimeType(undefined);
    }
    setDialogOpen(false);
  };

  // Add attachment from dialog
  const handleAddAttachment = () => {
    log.debug('Adding attachment', { type: dialogType, titleLength: dialogTitle.length });
    const transcript = dialogContent.trim();
    const newAttachment: Attachment = {
      id: uuidv4(),
      type: dialogType,
      content: dialogType === 'audio' && pendingAudioDataUrl
        ? pendingAudioDataUrl
        : dialogContent,
      originalName: dialogTitle,
      ...(dialogType === 'audio' && pendingAudioMimeType
        ? {
            mimeType: pendingAudioMimeType,
            ...(transcript ? { transcript } : {}),
          }
        : {}),
    };
    
    setAttachments(prev => [...prev, newAttachment]);
    transcriptionAbortRef.current?.abort();
    transcriptionAbortRef.current = null;
    rememberPendingAudio(null);
    setPendingAudioDataUrl(null);
    setPendingAudioMimeType(undefined);
    setTranscriptionState('idle');
    setDialogOpen(false);
  };
  
  // Remove attachment
  const handleRemoveAttachment = (id: string) => {
    log.debug('Removing attachment', { id });
    for (const { uri, uploadId } of attachments.find(attachment => attachment.id === id)?.stored ?? []) {
      if (!uri) discardUpload(uploadId);
    }
    setAttachments(prev => prev.filter(att => att.id !== id));
  };
  
  return (
    <>
      <PointerDragShield cursor={activeCursor} />
      <Paper 
        ref={composerRef}
        elevation={0}
        data-testid="chat-input-dropzone"
        onDragEnter={handleDragEnter}
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
        sx={{ 
          width: '100%',
          maxWidth: 'none',
          mx: 0,
          px: { xs: 1, sm: 2 },
          pt: 0.75,
          pb: { xs: 'max(6px, env(safe-area-inset-bottom))', sm: 0.75 },
          display: 'flex', 
          flexDirection: 'column',
          border: 0,
          borderTop: `1px solid ${theme.palette.divider}`,
          borderRadius: 0,
          bgcolor: 'background.paper',
          boxShadow: 'none',
          '& > :not([role="separator"])': { width: '100%', maxWidth: 1000, mx: 'auto' },
          position: 'relative',
          transition: theme.transitions.create(['border-color', 'background-color', 'box-shadow']),
          ...(isDraggingFiles && {
            borderColor: theme.palette.primary.main,
            bgcolor: alpha(theme.palette.primary.main, theme.palette.mode === 'dark' ? 0.18 : 0.08),
            boxShadow: `0 0 0 2px ${alpha(theme.palette.primary.main, 0.3)} inset, 0 22px 70px ${alpha(theme.palette.common.black, theme.palette.mode === 'dark' ? 0.34 : 0.12)}`,
          }),
        }}
      >
        {resizable && (
          <Box
            role="separator"
            tabIndex={0}
            aria-label={t('chat.input.resize')}
            aria-orientation="horizontal"
            aria-valuemin={MIN_EDITOR_HEIGHT}
            aria-valuemax={editorMetrics.maxHeight}
            aria-valuenow={Math.round(editorHeight ?? editorMetrics.height)}
            onPointerDown={(event: React.PointerEvent<HTMLDivElement>) => {
              if (event.button !== 0) return;
              const startY = event.clientY;
              const startHeight = composerRef.current?.querySelector('.global-reference-editable')
                ?.getBoundingClientRect().height ?? editorMetrics.height;
              startPointerDrag(event, 'row-resize', move => resizeEditor(startHeight + startY - move.clientY));
            }}
            onDoubleClick={resetEditorHeight}
            onKeyDown={(event) => {
              if (!['ArrowUp', 'ArrowDown', 'Home', 'End', 'Enter'].includes(event.key)) return;
              event.preventDefault();
              if (event.key === 'Enter') resetEditorHeight();
              else if (event.key === 'Home') resizeEditor(MIN_EDITOR_HEIGHT);
              else if (event.key === 'End') resizeEditor(editorMetrics.maxHeight);
              else resizeEditor((editorHeight ?? editorMetrics.height) + (event.key === 'ArrowUp' ? 16 : -16));
            }}
            sx={{
              position: 'absolute', top: -4, left: 0, right: 0, height: 8, zIndex: 3,
              cursor: 'row-resize', touchAction: 'none',
              '&::after': {
                content: '""', position: 'absolute', top: '50%', left: 0, right: 0,
                height: 1, bgcolor: 'divider', transition: 'height 120ms, background-color 120ms',
              },
              '&:hover::after, &:focus-visible::after': { height: 3, bgcolor: 'primary.main' },
            }}
          />
        )}
        {isDraggingFiles && (
          <Box
            sx={{
              position: 'absolute',
              inset: 0,
              zIndex: 2,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              pointerEvents: 'none',
              bgcolor: alpha(theme.palette.background.paper, 0.72),
              color: 'primary.main',
              fontWeight: 700,
              letterSpacing: '0.02em',
            }}
          >
            {t('chat.input.dropFiles')}
          </Box>
        )}
        {/* Attachments display */}
        {attachments.length > 0 && (
          <Box sx={{ mb: 2, display: 'flex', flexWrap: 'wrap', gap: 1 }}>
            {attachments.map((attachment) => {
              const name = attachment.originalName || t('chat.input.attachment', { type: attachment.type });
              const status = attachment.pending
                ? t('chat.attachments.reading')
                : attachmentStatusText(attachment, t, tp, formatNumber);
              const nameOnly = isNameOnlyNote(attachment.note);
              return (
              <Paper
                key={attachment.id}
                variant="outlined"
                data-testid="chat-attachment-chip"
                sx={{
                  p: 1,
                  display: 'flex',
                  alignItems: 'center',
                  borderRadius: 1,
                  bgcolor: 'background.default',
                  ...(nameOnly && { borderColor: 'warning.main' }),
                }}
              >
                {attachment.pending ? (
                  <CircularProgress size={18} sx={{ mr: 1 }} />
                ) : attachment.type === 'image' ? (
                  <Box
                    component="img"
                    src={attachment.content}
                    alt={attachment.originalName || t('chat.input.pastedImage')}
                    sx={{ width: 40, height: 40, objectFit: 'cover', borderRadius: 1, mr: 1 }}
                  />
                ) : attachment.type === 'video' ? (
                  <Box
                    component="video"
                    src={attachment.content}
                    sx={{ width: 40, height: 40, objectFit: 'cover', borderRadius: 1, mr: 1 }}
                  />
                ) : attachment.type === 'document' ? (
                  <AttachFileIcon fontSize="small" sx={{ mr: 1 }} />
                ) : (
                  <MicIcon fontSize="small" sx={{ mr: 1 }} />
                )}
                <Tooltip title={status ? `${name} · ${status}` : name}>
                  <Box sx={{ minWidth: 0, maxWidth: 260 }}>
                    <Typography variant="body2" noWrap>
                      {name}
                    </Typography>
                    {status && (
                      <Typography
                        variant="caption"
                        component="div"
                        data-testid="chat-attachment-status"
                        color={nameOnly ? 'warning.main' : 'text.secondary'}
                      >
                        {status}
                      </Typography>
                    )}
                  </Box>
                </Tooltip>
                <IconButton
                  size="small"
                  aria-label={t('chat.attachments.remove', { name })}
                  onClick={() => handleRemoveAttachment(attachment.id)}
                  sx={{ ml: 1 }}
                >
                  <CloseIcon fontSize="small" />
                </IconButton>
              </Paper>
              );
            })}
          </Box>
        )}
        
        {visibleSlashNotice && (
          <SlashCommandNoticeBanner notice={visibleSlashNotice} onClose={() => setSlashNotice(null)} />
        )}

        {slashMenuOpen && (
          <SlashCommandMenu
            commands={slashMatches}
            activeIndex={activeSlashIndex}
            emptyText={slashEmptyText}
            onHover={setSlashIndex}
            onChoose={chooseSlashCommand}
          />
        )}

        {/* Edit banner: shown while editing an existing message in the input. */}
        {isEditing && (
          <Box sx={{ mb: 1, display: 'flex', alignItems: 'center', gap: 1 }}>
            <Chip icon={<ActionIcon.Edit />} label={t('chat.input.editing')} size="small" color="warning" variant="outlined" />
            <Typography variant="caption" color="text.secondary">
              {t('chat.input.editKeys')}
            </Typography>
          </Box>
        )}

        {/* Input area */}
        <Box sx={{ display: 'flex', alignItems: 'flex-end', gap: 0.35 }}>
          <GlobalReferenceEditor
            ref={editorRef}
            value={isEditing ? (editing?.content ?? '') : message}
            onChange={handleMessageChange}
            globalNames={globalNames}
            suggestions={editorSuggestions}
            enhancedHitlist
            hitlistPlacement="top"
            multiline
            minRows={1}
            maxRows={isEditing ? 12 : 4}
            height={editorHeight}
            dataTour="chat-input"
            highlightWords={isEditing ? undefined : ULTRACODE_HIGHLIGHT}
            ariaLabel={isEditing ? t('chat.input.editMessage') : t('chat.input.message')}
            ariaControls={slashMenuOpen ? SLASH_MENU_ID : undefined}
            ariaActiveDescendant={slashMenuOpen && slashMatches[activeSlashIndex]
              ? slashOptionId(slashMatches[activeSlashIndex].name) : undefined}
            placeholder={isEditing ? t('chat.input.editPlaceholder') : (placeholder || t('chat.input.placeholder'))}
            onKeyDown={handleKeyPress}
            onPaste={handlePaste}
            // Never read-only: `disabled` flips to true on every conversation switch
            // (details loading), while a run is in flight and while a tool approval is
            // pending. Making the textbox contenteditable=false in those windows meant
            // the first click was swallowed and the user had to click a second time.
            // Sending is still blocked — see handleSend.
            disabled={false}
            autoFocus={isEditing}
            containerSx={{ flex: 1 }}
          />

          {/* Compose-only controls (attachments, audio) are hidden while editing. */}
          {!isEditing && (
            <>
          {/* File attachment button */}
          <Tooltip disableInteractive title={t('chat.input.attach')}>
            <IconButton
              color="primary"
              size="small"
              onClick={handleFileSelect}
              disabled={disabled || isRecording}
            >
              <AttachFileIcon />
            </IconButton>
          </Tooltip>

          {/* Hidden file input */}
          <input
            type="file"
            ref={fileInputRef}
            onChange={handleFileChange}
            style={{ display: 'none' }}
            multiple
            data-testid="chat-attach-input"
          />

          {/* Audio recording button */}
          <Tooltip disableInteractive title={isRecording ? t('chat.input.stopRecording') : t('chat.input.recordAudio')}>
            <IconButton
              color={isRecording ? "error" : "primary"}
              size="small"
              onClick={isRecording ? stopRecording : startRecording}
              disabled={disabled || isProcessing}
              aria-label={isRecording ? t('chat.input.stopRecording') : t('chat.input.recordAudio')}
            >
              <MicIcon />
              {isRecording && (
                <Typography
                  variant="caption"
                  sx={{
                    position: 'absolute',
                    bottom: -15,
                    fontSize: '0.7rem',
                    color: 'error.main'
                  }}
                >
                  {formatRecordingTime(recordingTime)}
                </Typography>
              )}
            </IconButton>
          </Tooltip>
          {isPhoneLayout && hasRunOptions && (
            <Tooltip disableInteractive title={t('chat.input.runOptions')}>
              <IconButton
                color={hasActiveRunOption ? 'primary' : 'default'}
                onClick={() => setMobileOptionsOpen(true)}
                aria-label={t('chat.input.runOptions')}
                aria-haspopup="dialog"
              >
                <TuneIcon />
              </IconButton>
            </Tooltip>
          )}
            </>
          )}

          {isEditing ? (
            <>
              {/* Save / cancel the edit */}
              <Tooltip disableInteractive title={t('chat.input.saveEdit')}>
                <span>
                  <IconButton
                    color="primary"
                    aria-label={t('chat.input.saveEdit')}
                    onClick={handleSaveEdit}
                    disabled={!editing?.content.trim()}
                  >
                    <CheckIcon />
                  </IconButton>
                </span>
              </Tooltip>
              <Tooltip disableInteractive title={t('chat.input.cancelEdit')}>
                <IconButton color="default" aria-label={t('chat.input.cancelEdit')} onClick={() => onCancelEdit?.()}>
                  <CloseIcon />
                </IconButton>
              </Tooltip>
            </>
          ) : (
            /* Send button */
            <Tooltip disableInteractive title={t('chat.input.send')}>
              <span>
                <IconButton
                  color="primary"
                  onClick={handleSend}
                  disabled={!pendingSlashCommand && (disabled || attachmentsPending || (!message.trim() && attachments.length === 0))}
                  aria-label={t('chat.input.send')}
                  sx={{
                    width: 34,
                    height: 34,
                    color: '#fff',
                    background: `linear-gradient(135deg, ${theme.palette.primary.light}, ${theme.palette.primary.main} 58%, ${theme.palette.secondary.main})`,
                    boxShadow: `0 4px 12px ${alpha(theme.palette.primary.main, 0.24)}`,
                    '& .MuiSvgIcon-root': { fontSize: 18 },
                    '&:hover': {
                      background: `linear-gradient(135deg, ${theme.palette.primary.light}, ${theme.palette.primary.main} 48%, ${theme.palette.secondary.main})`,
                      boxShadow: `0 6px 16px ${alpha(theme.palette.primary.main, 0.32)}`,
                    },
                    '&.Mui-disabled': {
                      color: 'text.disabled',
                      background: alpha(theme.palette.text.disabled, 0.12),
                      boxShadow: 'none',
                    },
                  }}
                >
                  <SendIcon />
                </IconButton>
              </span>
            </Tooltip>
          )}
        </Box> {/* End of Input area Box */}

        {/* Run options: current-node pill + tool approval + execute-in-debugger */}
        {!isPhoneLayout && hasRunOptions && (
          <Box
            sx={{
              mt: 0.5,
              display: 'flex',
              justifyContent: 'flex-start',
              alignItems: 'center',
              flexWrap: 'wrap',
              gap: 0.75,
              '& .MuiChip-root': { height: 22, fontSize: '0.72rem' },
              '& .MuiChip-icon': { fontSize: 14 },
              '& .MuiFormControlLabel-root': { ml: 0 },
              '& .MuiCheckbox-root': { p: 0.25, mr: 0.5 },
              '& .MuiCheckbox-root .MuiSvgIcon-root': { fontSize: 16 },
            }}
          >
            {/* Where this chat's agents work: project folder, branch, worktree. */}
            {projectControl}
            {/* Quick Chat model and generation controls (model, effort, etc.). */}
            {modelControl}
            {/* Node picker: shows the node this turn runs on; click to open the
                visual picker and choose a node from the pre-rendered flow. */}
            {(onSelectNode || isEditing) && availableNodes.length > 0 && (
              <>
                <Tooltip disableInteractive title={isEditing
                  ? t('chat.input.nodeEditing')
                  : (nodeOverrideActive
                    ? t('chat.input.nodeOverride')
                    : t('chat.input.nodeAutomatic'))}>
                  <Chip
                    icon={<AccountTreeIcon />}
                    label={currentNodeLabel}
                    size="small"
                    color={(isEditing || nodeOverrideActive) ? 'primary' : 'default'}
                    variant={(isEditing || nodeOverrideActive) ? 'filled' : 'outlined'}
                    onClick={() => setPickerOpen(true)}
                    disabled={isEditing ? false : disabled}
                  />
                </Tooltip>
                <FlowNodePicker
                  open={pickerOpen}
                  flow={flow}
                  selectedNodeId={pickerSelectedId}
                  allowAutomatic={!isEditing}
                  onSelect={handlePickNode}
                  onClose={() => setPickerOpen(false)}
                />
              </>
            )}
            {onRequireApprovalChange && (
            <FormControlLabel
              control={
                <Checkbox
                  checked={requireApproval}
                  onChange={(e) => onRequireApprovalChange(e.target.checked)}
                  size="small"
                  disabled={approvalSettingDisabled ?? disabled}
                />
              }
              label={<Typography variant="caption">{t('chat.input.requireApprovals')}</Typography>}
              sx={{ mr: 'auto' }} // Push to the left
            />
            )}
            {/* THE Debugger button (replaces the old checkbox + the live-run
                "attach debugger" floater). Never disabled by `disabled`: the
                composer is disabled while a run is in flight or paused, which
                is exactly when opening the debugger is most useful. */}
            {onToggleDebugger && (
              <Tooltip disableInteractive title={debuggerOpen ? t('chat.input.debuggerClose') : t('chat.input.debuggerOpen')}>
                <Chip
                  icon={<BugReportIcon />}
                  label={t('chat.input.debugger')}
                  size="small"
                  color={debuggerOpen ? 'primary' : 'default'}
                  variant={debuggerOpen ? 'filled' : 'outlined'}
                  onClick={onToggleDebugger}
                  aria-pressed={debuggerOpen}
                  sx={{ ml: 1 }}
                />
              </Tooltip>
            )}
          </Box>
        )} {/* End of Checkboxes Box */}
      </Paper> {/* End of main Paper component */}

      {/* Phone-only run settings: keep the composer to one row while preserving
          every desktop option in a reachable, touch-friendly bottom sheet. */}
      <Drawer
        anchor="bottom"
        open={isPhoneLayout && mobileOptionsOpen}
        onClose={() => setMobileOptionsOpen(false)}
        slotProps={{ paper: {
          role: 'dialog',
          'aria-label': t('chat.input.runOptions'),
          sx: {
            borderRadius: '18px 18px 0 0',
            px: 2,
            pt: 1.5,
            pb: 'max(16px, env(safe-area-inset-bottom))',
          },
        } }}
      >
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mb: 1 }}>
          <TuneIcon color="primary" />
          <Typography variant="h6" sx={{ flex: 1 }}>{t('chat.input.runOptions')}</Typography>
          <IconButton onClick={() => setMobileOptionsOpen(false)} aria-label={t('common.close')}>
            <CloseIcon />
          </IconButton>
        </Box>

        {projectControl && (
          <>
            <Typography variant="overline" color="text.secondary">{t('projects.menu.project')}</Typography>
            <Box sx={{ mb: 1 }}>{projectControl}</Box>
          </>
        )}

        {modelControl && (
          <>
            <Typography variant="overline" color="text.secondary">{t('chat.input.modelSection')}</Typography>
            <Box sx={{ mb: 1 }}>{modelControl}</Box>
          </>
        )}

        {(onSelectNode || isEditing) && availableNodes.length > 0 && (
          <>
            <Typography variant="overline" color="text.secondary">{t('chat.nodePicker.title')}</Typography>
            <Chip
              icon={<AccountTreeIcon />}
              label={currentNodeLabel}
              color={(isEditing || nodeOverrideActive) ? 'primary' : 'default'}
              variant={(isEditing || nodeOverrideActive) ? 'filled' : 'outlined'}
              onClick={() => setPickerOpen(true)}
              disabled={isEditing ? false : disabled}
              sx={{ alignSelf: 'flex-start', mb: 1 }}
            />
            <FlowNodePicker
              open={pickerOpen}
              flow={flow}
              selectedNodeId={pickerSelectedId}
              allowAutomatic={!isEditing}
              onSelect={handlePickNode}
              onClose={() => setPickerOpen(false)}
            />
          </>
        )}

        {onRequireApprovalChange && (
          <FormControlLabel
            control={
              <Checkbox
                checked={requireApproval}
                onChange={(e) => onRequireApprovalChange(e.target.checked)}
                disabled={approvalSettingDisabled ?? disabled}
              />
            }
            label={t('chat.input.requireApprovals')}
          />
        )}
        {onToggleDebugger && (
          <Chip
            icon={<BugReportIcon />}
            label={debuggerOpen ? t('chat.input.debuggerClose') : t('chat.input.debuggerOpen')}
            color={debuggerOpen ? 'primary' : 'default'}
            variant={debuggerOpen ? 'filled' : 'outlined'}
            onClick={() => { onToggleDebugger(); setMobileOptionsOpen(false); }}
            aria-pressed={debuggerOpen}
            sx={{ alignSelf: 'flex-start', mt: 1 }}
          />
        )}
      </Drawer>

      {/* Dialog for attachment preview/editing */}
      <Dialog
        open={dialogOpen}
        onClose={handleCloseDialog}
        maxWidth="md"
        fullWidth
      >
        <DialogTitle>
          {dialogTitle}
          {!isProcessing && (
            <Box
              sx={{ display: "flex", alignItems: "center", gap: 0.5,
                position: 'absolute',
                right: 8,
                top: 8,
              }}
            >
              <AskFlujoButton />
              <BugReportButton variant="icon" />
              <IconButton
                aria-label={t('common.close')}
                onClick={handleCloseDialog}
              >
                <CloseIcon />
              </IconButton>
            </Box>
          )}
        </DialogTitle>
        <DialogContent dividers>
          {isProcessing ? (
            <Box sx={{ display: 'flex', justifyContent: 'center', flexDirection: 'column', alignItems: 'center', p: 4 }}>
              <CircularProgress
                value={dialogType === 'audio' && transcriptionProgress ? transcriptionProgress : undefined}
                variant={dialogType === 'audio' && transcriptionProgress > 0 ? 'determinate' : 'indeterminate'}
              />
              {dialogType === 'audio' && (
                <Box sx={{ mt: 2, textAlign: 'center' }}>
                  <Typography variant="body2">
                    {transcriptionStatus || t('chat.input.processingAudio')}
                  </Typography>
                  {transcriptionProgress > 0 && (
                    <Typography variant="body2" color="text.secondary" sx={{ mt: 1 }}>
                      {Math.round(transcriptionProgress)}%
                    </Typography>
                  )}
                </Box>
              )}
            </Box>
          ) : (
            <Box>
              {dialogType === 'audio' &&
                transcriptionState !== 'idle' &&
                transcriptionState !== 'success' &&
                transcriptionState !== 'cancelled' && (
                  <Typography
                    color={transcriptionState === 'error' ? 'error' : 'text.secondary'}
                    sx={{ mb: 2 }}
                  >
                    {transcriptionStatus}
                  </Typography>
                )}
              <TextField
                multiline
                fullWidth
                minRows={10}
                maxRows={20}
                value={dialogContent}
                onChange={(e) => setDialogContent(e.target.value)}
                variant="outlined"
                placeholder={dialogType === 'document' ? t('chat.input.documentContent') : t('chat.input.audioTranscription')}
              />
            </Box>
          )}
        </DialogContent>
        <DialogActions>
          <Button onClick={handleCloseDialog}>
            {t('common.cancel')}
          </Button>
          {dialogType === 'audio' &&
            !isProcessing &&
            (transcriptionState === 'empty' || transcriptionState === 'error') &&
            hasPendingAudio && (
              <Button onClick={handleRetryTranscription}>
                {t('chat.input.retryTranscription')}
              </Button>
            )}
          <Button 
            onClick={handleAddAttachment} 
            variant="contained" 
            disabled={
              isProcessing ||
              (dialogType === 'audio'
                ? !pendingAudioDataUrl ||
                  (transcriptionState !== 'disabled' && !dialogContent.trim())
                : !dialogContent.trim())
            }
          >
            {t('chat.input.addToMessage')}
          </Button>
        </DialogActions>
      </Dialog>
    </>
  );
};

export default ChatInput;
