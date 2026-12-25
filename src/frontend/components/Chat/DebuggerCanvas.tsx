"use client";

import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import {
    Box, Typography, List, ListItem, ListItemButton, ListItemText, Button, CircularProgress, Alert,
    Accordion, AccordionSummary, AccordionDetails, // Import Accordion components
    IconButton, Tooltip, Menu, MenuItem, ListItemIcon, Chip, alpha
} from '@mui/material';
import ExpandMoreIcon from '@mui/icons-material/ExpandMore'; // Import icon for Accordion
import ChevronLeftIcon from '@mui/icons-material/ChevronLeft';
import ChevronRightIcon from '@mui/icons-material/ChevronRight';
import FiberManualRecordIcon from '@mui/icons-material/FiberManualRecord';
import RemoveCircleOutlineIcon from '@mui/icons-material/RemoveCircleOutlined';
import DeleteSweepOutlinedIcon from '@mui/icons-material/DeleteSweepOutlined';
import BuildOutlinedIcon from '@mui/icons-material/BuildOutlined';
import { useTheme } from '@mui/material/styles';
import { ReactFlow, useNodesState, useEdgesState, Node, Edge, ReactFlowProvider } from '@xyflow/react'; // Import ReactFlow components
import type { DebuggerStateView, DebuggerStepView } from '@/shared/types/execution/debuggerState';
import { Flow } from '@/shared/types/flow'; // Import shared Flow type
import type { ExecutionEvent } from '@/shared/types/execution/events';
import { createLogger } from '@/utils/logger';

import { nodeTypes, edgeTypes } from '@/frontend/components/Flow/FlowManager/FlowBuilder/Canvas/stepTypes';
import { NamesContext, useNames } from '@/frontend/components/Flow/FlowManager/FlowBuilder/CustomNodes/names';
import {
  buildDebuggerFrames,
  debuggerFramePath,
  DEBUGGER_ROOT_FRAME_KEY,
  type DebuggerFrame,
} from '@/utils/shared/debuggerFrames';
import {
  ANY_TOOL_BREAKPOINT,
  nodeBreakpoints,
  toolBreakpointNames,
  toolNodeBreakpointIds,
  TOOL_NODE_BREAKPOINT_PREFIX,
} from '@/utils/shared/debugBreakpoints';
import { stepName, type StepData } from '@/frontend/components/Agents/steps/stepWords';
import { loadChatAgent } from './chatAgent';
import RunResourcesPanel from './RunResourcesPanel';
import { useKeyChange, useKeyedState } from '@/frontend/hooks/useKeyedState';
import { useInterval, useTimeout } from '@/frontend/hooks/timing';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { debugBoundaryEdgeIds } from '@/utils/shared/debugBoundaryGraph';

// Import Canvas components if needed (or create simplified versions)
// import { CanvasControls } from '@/frontend/components/Flow/FlowManager/FlowBuilder/Canvas/components/CanvasControls';

const log = createLogger('frontend/components/Chat/DebuggerCanvas');

// Define props for the DebuggerCanvas
interface DebuggerCanvasProps {
  debugState: DebuggerStateView;
  conversationId: string;
  onStep: () => void; // Callback for Next Step button
  onContinue: () => void; // Callback for Continue button
  onCancel: () => void; // Callback for Cancel button
  isLoading: boolean; // To disable buttons during API calls
  breakpoints?: string[]; // Node IDs with active breakpoints (+ `tool:` entries)
  onToggleBreakpoint?: (nodeId: string) => void; // Toggle a breakpoint on node click
  /** Replace the whole breakpoint set — used by the canvas context menu for
   *  bulk actions (clear all, arm/disarm the tool-call breakpoint). */
  onSetBreakpoints?: (breakpoints: string[]) => void;
  /** What happened in the chat and its helpers since the debugger is shown, in order. */
  executionEvents?: readonly ExecutionEvent[];
}

// Teal, matching RESOURCE_COLOR in CustomNodes.
const RESOURCE_HIGHLIGHT = '#009688';
/** So long a step or a resource stays marked after something happened there. */
const LIVE_HIGHLIGHT_TTL_MS = 4_000;
const EMPTY_EXECUTION_EVENTS: readonly ExecutionEvent[] = [];

const RAW: React.CSSProperties = {
  whiteSpace: 'pre-wrap', wordBreak: 'break-all', maxHeight: '260px', overflowY: 'auto', background: 'var(--surface-raised)',
  color: 'var(--foreground)', padding: '8px', borderRadius: '4px', fontSize: '0.75rem', margin: 0,
};

function escapeCssAttribute(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

function formatToolArguments(value: string): string {
  try {
    return JSON.stringify(JSON.parse(value || '{}'), null, 2);
  } catch {
    return value;
  }
}

type FlowCacheEntry =
  | { status: 'ready'; flow: Flow }
  | { status: 'missing' }
  | { status: 'error' };

const agentKeyOf = (frame: DebuggerFrame): string => frame.conversationId ?? frame.flowId;

const DebuggerCanvas: React.FC<DebuggerCanvasProps> = ({
  debugState,
  conversationId,
  onStep,
  onContinue,
  onCancel,
  isLoading,
  breakpoints,
  onToggleBreakpoint,
  onSetBreakpoints,
  executionEvents = EMPTY_EXECUTION_EVENTS,
}) => {
  const theme = useTheme();
  const { t, tp, formatDate: formatLocalizedDate } = useI18n();
  // The selected step follows the newest step whenever the trace changes (a
  // step was added, or the trace was cleared); -1 when there is no trace.
  const [currentStepIndex, setCurrentStepIndex] = useKeyedState<number>(
    debugState.executionTrace,
    (debugState.executionTrace?.length ?? 0) - 1,
  );

  const frameState = useMemo(
    () => buildDebuggerFrames(debugState.flowId ?? '', executionEvents, conversationId),
    [conversationId, debugState.flowId, executionEvents],
  );
  // Flow definitions are session-scoped: another conversation or flow starts
  // from the root frame with an empty definition cache.
  const frameSessionKey = `${conversationId}\u0000${debugState.flowId ?? ''}`;
  const [selectedFrameKey, setSelectedFrameKey] = useState<string>(DEBUGGER_ROOT_FRAME_KEY);
  // Follow the most recent qualified event frame. A manual history selection is
  // preserved until another event arrives, at which point live-follow resumes.
  useKeyChange(`${frameState.activeFrameKey}\u0000${executionEvents.length}`, () => {
    setSelectedFrameKey(frameState.activeFrameKey);
  });
  useKeyChange(frameSessionKey, () => setSelectedFrameKey(DEBUGGER_ROOT_FRAME_KEY));
  const [flowCache, setFlowCache] = useKeyedState<Record<string, FlowCacheEntry>>(frameSessionKey, {});
  const requestedAgentsRef = useRef<Set<string>>(new Set());
  const flowSessionRef = useRef(0);

  // State for React Flow nodes and edges with correct explicit types
  const [nodes, setNodes, onNodesChange] = useNodesState<Node>([]); // Use Node, not Node[]
  const [edges, setEdges, onEdgesChange] = useEdgesState<Edge>([]); // Use Edge, not Edge[]

  useEffect(() => {
    flowSessionRef.current += 1;
    requestedAgentsRef.current.clear();
  }, [frameSessionKey]);

  const selectedFrame = frameState.frames[selectedFrameKey]
    ?? frameState.frames[frameState.activeFrameKey]
    ?? frameState.frames[DEBUGGER_ROOT_FRAME_KEY];

  const selectedFramePath = useMemo(
    () => debuggerFramePath(frameState, selectedFrame.key),
    [frameState, selectedFrame.key],
  );

  // The shown frame, and its parents to fall back on until its own agent is there.
  useEffect(() => {
    const session = flowSessionRef.current;
    for (const frame of selectedFramePath) {
      const agentKey = agentKeyOf(frame);
      if (!frame.flowId || requestedAgentsRef.current.has(agentKey)) continue;
      requestedAgentsRef.current.add(agentKey);
      const keep = (entry: FlowCacheEntry) => {
        if (flowSessionRef.current === session) setFlowCache(prev => ({ ...prev, [agentKey]: entry }));
      };
      loadChatAgent(frame.conversationId, frame.flowId).then(
        flow => keep(flow ? { status: 'ready', flow } : { status: 'missing' }),
        error => {
          log.warn('Could not load the agent of a debugger frame', error);
          if (flowSessionRef.current === session) requestedAgentsRef.current.delete(agentKey);
          keep({ status: 'error' });
        },
      );
    }
  }, [selectedFramePath, setFlowCache]);

  const selectedFlowEntry = flowCache[agentKeyOf(selectedFrame)];

  // If a child definition is unavailable, keep the nearest loaded parent graph
  // on screen. The child frame remains selectable and its diagnostic stays
  // visible, so a missing graph never makes the parent debugger unusable.
  let canvasFrame: DebuggerFrame = selectedFrame;
  while (flowCache[agentKeyOf(canvasFrame)]?.status !== 'ready' && canvasFrame.parentKey) {
    canvasFrame = frameState.frames[canvasFrame.parentKey] ?? frameState.frames[DEBUGGER_ROOT_FRAME_KEY];
  }
  const canvasFlowEntry = flowCache[agentKeyOf(canvasFrame)];
  const flowDefinition = canvasFlowEntry?.status === 'ready' ? canvasFlowEntry.flow : null;
  const rootFlowEntry = flowCache[agentKeyOf(frameState.frames[DEBUGGER_ROOT_FRAME_KEY])];
  const flowLoading = !!debugState.flowId && !flowDefinition && !rootFlowEntry;
  const flowError = !debugState.flowId
    ? t('chat.executed.noAgent')
    : rootFlowEntry?.status === 'missing'
      ? t('chat.executed.notFound')
      : rootFlowEntry?.status === 'error'
        ? t('chat.executed.loadFailed')
        : null;
  const childFlowNotice = selectedFrame.key !== DEBUGGER_ROOT_FRAME_KEY
    && selectedFlowEntry?.status !== 'ready'
      ? !selectedFlowEntry
        ? t('chat.debug.loadingChild', { agent: selectedFrame.displayName })
        : t('chat.debug.childUnavailable', { agent: selectedFrame.displayName })
      : null;

  // Initialize/Update React Flow nodes and edges when the selected frame's
  // resolved definition changes.
  useEffect(() => {
    if (!flowDefinition) {
      setNodes([]);
      setEdges([]);
      return;
    }
    log.debug(`Setting debugger graph for flow ${flowDefinition.id}`);
    setNodes(flowDefinition.nodes.map(node => ({
      ...node,
      draggable: false,
      selectable: false,
      connectable: false,
    })));
    setEdges(flowDefinition.edges.map(edge => ({ ...edge, selectable: false })));
  }, [flowDefinition, setNodes, setEdges]);

  // NOTE: current-node highlighting + breakpoint markers are applied via a
  // derived `displayNodes` memo (below), not by mutating node state in an
  // effect. The previous effect listed `nodes` in its deps while calling
  // setNodes, which caused a re-render loop.

  const handleStepSelect = (index: number) => {
    // Ensure index is valid before setting
    if (debugState.executionTrace && index >= 0 && index < debugState.executionTrace.length) {
       log.debug(`Trace step selected: ${index}`);
       setCurrentStepIndex(index);
    } else {
       log.warn(`Invalid step index selected: ${index}`);
    }
  };

  // Corrected handlePreviousStep
  const handlePreviousStep = useCallback(() => {
      log.debug(`Previous button clicked. Current index: ${currentStepIndex}`);
      if (currentStepIndex > 0) {
          const newIndex = currentStepIndex - 1;
          log.debug(`Setting current step index to: ${newIndex}`);
          setCurrentStepIndex(newIndex);
      } else {
          log.debug("Already at the first step, cannot go previous.");
      }
  }, [currentStepIndex]); // Dependency on currentStepIndex

  const handleNextStep = useCallback(() => {
      log.debug(`Next button clicked. Current index: ${currentStepIndex}, Trace length: ${debugState.executionTrace?.length}`);
      if (debugState.executionTrace && currentStepIndex < debugState.executionTrace.length - 1) {
          // Just navigate the existing trace
          const newIndex = currentStepIndex + 1;
          log.debug(`Navigating to next trace step: ${newIndex}`);
          setCurrentStepIndex(newIndex);
      } else {
          // If at the end, trigger the actual step execution via callback
          log.info("At end of trace, triggering API call for next step.");
          onStep(); // Call the passed-in onStep function
      }
  }, [currentStepIndex, debugState.executionTrace, onStep]); // Added dependencies

  // Derive the current step data for the inspector
  const currentStepData: DebuggerStepView | undefined = useMemo(() => {
    if (debugState.executionTrace && currentStepIndex >= 0 && currentStepIndex < debugState.executionTrace.length) {
      return debugState.executionTrace[currentStepIndex];
    }
    return undefined; // Explicitly return undefined if conditions aren't met
  }, [debugState.executionTrace, currentStepIndex]); // Added closing parenthesis and dependency array
  const execResultSnapshot = currentStepData?.execResultSnapshot
    && typeof currentStepData.execResultSnapshot === 'object'
    ? currentStepData.execResultSnapshot as Record<string, unknown>
    : undefined;

  const debugBoundary = debugState.debugBoundary;
  const boundaryColor = debugBoundary?.phase === 'before'
    ? theme.palette.warning.main
    : theme.palette.success.main;
  const boundaryOperationLabel = (operation: NonNullable<typeof debugBoundary>['operation']) =>
    t(`chat.debug.boundary.operation.${operation}` as Parameters<typeof t>[0]);
  const boundaryPhaseLabel = (
    phase: 'before' | 'after',
    operation: NonNullable<typeof debugBoundary>['operation'],
  ) => t(`chat.debug.boundary.${phase}` as Parameters<typeof t>[0], {
    operation: boundaryOperationLabel(operation),
  });
  const boundaryTitle = debugBoundary
    ? debugBoundary.previousOperation
      ? t('chat.debug.boundary.transition', {
          from: boundaryPhaseLabel('after', debugBoundary.previousOperation),
          to: boundaryPhaseLabel('before', debugBoundary.operation),
        })
      : debugBoundary.nextOperation
        ? t('chat.debug.boundary.transition', {
            from: boundaryPhaseLabel('after', debugBoundary.operation),
            to: boundaryPhaseLabel('before', debugBoundary.nextOperation),
          })
        : boundaryPhaseLabel(debugBoundary.phase, debugBoundary.operation)
    : '';

  // Resolve the boundary to real graph edges. Graph transitions carry the
  // authored edge id directly; MCP tool calls carry the advertising MCP node
  // ids through the persisted tool-name map. Synthetic tools have no graph edge.
  const boundaryEdgeIds = useMemo(
    () => debugBoundaryEdgeIds(debugBoundary, edges),
    [debugBoundary, edges],
  );
  const boundaryEdges = useMemo(
    () => edges.filter(edge => boundaryEdgeIds.has(edge.id)),
    [edges, boundaryEdgeIds],
  );

  const displayEdges = useMemo(() => edges.map(edge => {
    if (!debugBoundary || !boundaryEdgeIds.has(edge.id)) return edge;
    return {
      ...edge,
      data: {
        ...(edge.data ?? {}),
        debuggerActivity: {
          phase: debugBoundary.phase,
          operation: debugBoundary.operation,
        },
      },
    };
  }), [edges, debugBoundary, boundaryEdgeIds]);

  // React Flow exposes the authored handle id in the DOM. Build scoped selectors
  // for the exact two endpoints instead of lighting every connector on a node.
  const boundaryHandleSelectors = useMemo(() => {
    const selectors: Record<string, Record<string, unknown>> = {};
    for (const edge of boundaryEdges) {
      const endpoints = [
        { nodeId: edge.source, handleId: edge.sourceHandle },
        { nodeId: edge.target, handleId: edge.targetHandle },
      ];
      for (const endpoint of endpoints) {
        if (!endpoint.handleId) continue;
        const nodeId = escapeCssAttribute(endpoint.nodeId);
        const handleId = escapeCssAttribute(endpoint.handleId);
        selectors[`& .react-flow__node[data-id="${nodeId}"] [data-handleid="${handleId}"]`] = {
          backgroundColor: boundaryColor,
          borderColor: theme.palette.background.paper,
          boxShadow: `0 0 0 4px ${alpha(boundaryColor, 0.24)}, 0 0 14px ${boundaryColor}`,
          transform: 'scale(1.28)',
          transition: 'transform 140ms ease, box-shadow 140ms ease',
          zIndex: 20,
        };
      }
    }
    return selectors;
  }, [boundaryEdges, boundaryColor, theme.palette.background.paper]);

  // While something happened just now, a clock lets its highlight fade.
  const [now, setNow] = useState<number>(() => Date.now());
  useTimeout(() => setNow(Date.now()), 0, executionEvents.length);
  const happened = Object.values(canvasFrame.nodeActivity).map(({ ts }) => ts);
  useInterval(() => setNow(Date.now()), happened.some(ts => now - ts < LIVE_HIGHLIGHT_TTL_MS) ? 350 : null);

  const liveActivityFor = useCallback((node: Node) => {
    const activity = canvasFrame.nodeActivity[node.id];
    return activity && now - activity.ts < LIVE_HIGHLIGHT_TTL_MS ? activity : null;
  }, [canvasFrame, now]);

  const breakpointKeyForNode = useCallback((node: Node): string | null => {
    // Child runs currently stream into the parent debugger but execute in their
    // own SharedState. Do not pretend a parent breakpoint can stop them.
    if (canvasFrame.key !== DEBUGGER_ROOT_FRAME_KEY) return null;
    const nodeType = typeof node.data?.type === 'string' ? node.data.type : node.type;
    // MCP nodes are passive attachments. Translate the canvas affordance into
    // "break on any runtime tool supplied by this attachment".
    if (nodeType === 'mcp') return `${TOOL_NODE_BREAKPOINT_PREFIX}${node.id}`;
    // Resource/trigger nodes are data/event wiring, not executable visits.
    if (nodeType === 'resource' || nodeType === 'trigger') return null;
    return node.id;
  }, [canvasFrame.key]);

  // Derived nodes for display: highlight the inspected step's node (warning),
  // live activity (primary/teal, fading by age), and breakpoint nodes (error).
  // Precedence: debug step > live activity > breakpoint. Computed, not
  // stateful, to avoid render loops.
  const displayNodes = useMemo(() => {
    const highlightId = canvasFrame.key === DEBUGGER_ROOT_FRAME_KEY ? currentStepData?.nodeId : undefined;
    return nodes.map((node: Node) => {
      const isCurrent = node.id === highlightId;
      const isBoundaryNode = canvasFrame.key === DEBUGGER_ROOT_FRAME_KEY && !!debugBoundary && (
        node.id === debugBoundary.nodeId || node.id === debugBoundary.targetNodeId
      );
      const breakpointKey = breakpointKeyForNode(node);
      const isBreakpoint = !!breakpointKey && !!breakpoints?.includes(breakpointKey);
      const live = isCurrent || isBoundaryNode ? null : liveActivityFor(node);
      const liveOpacity = live ? Math.max(0.25, 1 - (now - live.ts) / LIVE_HIGHLIGHT_TTL_MS) : 0;
      const liveColor = live?.kind === 'active' ? theme.palette.primary.main : RESOURCE_HIGHLIGHT;
      return {
        ...node,
        // A breakpoint used to be a thin dashed border that disappeared under
        // the current-node/live highlights and was easy to miss entirely. It is
        // now a class on the node wrapper: the canvas styles it with a solid
        // red ring, a halo and a red dot marker (like a gutter breakpoint in an
        // IDE), so it stays visible WHILE the node is executing/highlighted.
        className: [
          node.className,
          isBreakpoint ? 'flujo-breakpoint' : null,
          isBoundaryNode ? `flujo-debug-boundary flujo-debug-${debugBoundary?.phase}` : null,
        ]
          .filter(Boolean)
          .join(' ') || undefined,
        style: {
          ...node.style,
          border: isBoundaryNode
            ? `3px solid ${boundaryColor}`
            : isCurrent
            ? `2px solid ${theme.palette.warning.main}`
            : live
              ? `2px solid ${liveColor}`
              : (node.style?.border as string | undefined),
          boxShadow: isBoundaryNode
            ? `0 0 0 5px ${alpha(boundaryColor, 0.18)}, 0 0 16px ${boundaryColor}`
            : isCurrent
            ? `0 0 10px ${theme.palette.warning.light}`
            : live
              ? `0 0 ${live.kind === 'resource-write' ? 14 : 10}px ${liveColor}${Math.round(liveOpacity * 255).toString(16).padStart(2, '0')}`
              : undefined,
        },
      };
    });
  }, [nodes, canvasFrame.key, currentStepData, debugBoundary, boundaryColor, breakpoints, theme, liveActivityFor, now, breakpointKeyForNode]);

  // --- Breakpoint context menu ---------------------------------------------
  // Right-clicking a node (or the empty canvas) opens the breakpoint menu:
  // discoverable, and it also carries the bulk actions that have nowhere else
  // to live (clear all, break on every tool call).
  const [bpMenu, setBpMenu] = useState<{
    x: number;
    y: number;
    breakpointKey?: string;
    nodeLabel?: string;
    unavailableReason?: string;
  } | null>(null);
  const closeBpMenu = useCallback(() => setBpMenu(null), []);
  const activeBreakpoints = breakpoints ?? [];
  const toolBreakOn = activeBreakpoints.includes(ANY_TOOL_BREAKPOINT);

  const names = useNames();
  const handleNodeContextMenu = useCallback((event: React.MouseEvent, node: Node) => {
    event.preventDefault();
    const breakpointKey = breakpointKeyForNode(node);
    setBpMenu({
      x: event.clientX,
      y: event.clientY,
      ...(breakpointKey ? { breakpointKey } : {}),
      nodeLabel: stepName({ data: { ...node.data, type: node.type } as StepData }, t, names.apps),
      ...(!breakpointKey
        ? { unavailableReason: canvasFrame.key === DEBUGGER_ROOT_FRAME_KEY
            ? t('chat.debug.breakpointPassiveNode')
            : t('chat.debug.breakpointChildRun') }
        : {}),
    });
  }, [breakpointKeyForNode, canvasFrame.key, names, t]);

  const handlePaneContextMenu = useCallback((event: React.MouseEvent | MouseEvent) => {
    event.preventDefault();
    setBpMenu({ x: (event as React.MouseEvent).clientX, y: (event as React.MouseEvent).clientY });
  }, []);

  const toggleToolBreakpoint = useCallback(() => {
    if (!onSetBreakpoints) return;
    onSetBreakpoints(
      toolBreakOn
        ? activeBreakpoints.filter(b => b !== ANY_TOOL_BREAKPOINT)
        : [...activeBreakpoints, ANY_TOOL_BREAKPOINT],
    );
    closeBpMenu();
  }, [onSetBreakpoints, toolBreakOn, activeBreakpoints, closeBpMenu]);

  const clearAllBreakpoints = useCallback(() => {
    onSetBreakpoints?.([]);
    closeBpMenu();
  }, [onSetBreakpoints, closeBpMenu]);

  const frameLabel = useCallback((frame: DebuggerFrame) => {
    const cached = flowCache[agentKeyOf(frame)];
    const base = frame.key === DEBUGGER_ROOT_FRAME_KEY && cached?.status === 'ready'
      ? cached.flow.name
      : frame.displayName;
    return frame.laneIndex == null ? base : `${base} · lane ${frame.laneIndex + 1}`;
  }, [flowCache]);

  const trackerBody = (
    <Box>
      <Box>
        <Typography variant="caption" color="textSecondary" gutterBottom sx={{ display: 'block' }}>{t('chat.debug.executionTrace')}</Typography>
        <List dense disablePadding>
          {debugState.executionTrace?.map((step, index) => (
            <ListItem key={step.stepIndex} disablePadding>
              <ListItemButton
                selected={index === currentStepIndex}
                onClick={() => handleStepSelect(index)}
              >
                <ListItemText primary={`${step.stepIndex}: ${step.nodeName || step.nodeId}`} secondary={step.nodeType} />
              </ListItemButton>
            </ListItem>
          ))}
          {debugBoundary && (
            <ListItem disablePadding data-testid="debug-boundary-row">
              <ListItemButton
                selected
                disableRipple
                sx={{
                  cursor: 'default',
                  borderLeft: `3px solid ${boundaryColor}`,
                  bgcolor: alpha(boundaryColor, 0.1),
                }}
              >
                <ListItemText
                  primary={`B${debugBoundary.index}: ${boundaryTitle}`}
                  secondary={debugBoundary.targetNodeId
                    ? `${debugBoundary.nodeId ?? '?'} → ${debugBoundary.targetNodeId}`
                    : debugBoundary.nodeId}
                />
              </ListItemButton>
            </ListItem>
          )}
          {isLoading && ( // Show loading indicator at the end if stepping
               <ListItem>
                  <CircularProgress size={20} sx={{ margin: 'auto' }}/>
               </ListItem>
          )}
        </List>
      </Box>
      <Box sx={{ position: 'relative', height: 320, my: 1 }}>
        <Box sx={{ height: '100%', minHeight: 0, display: 'flex', flexDirection: 'column' }}>
          <Box sx={{ px: 1, py: 0.5, borderBottom: `1px solid ${theme.palette.divider}`, flexShrink: 0 }}>
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.25, overflowX: 'auto' }}>
              {selectedFrame.parentKey && (
                <Tooltip title={t('chat.debug.backToParent')}>
                  <IconButton
                    size="small"
                    onClick={() => setSelectedFrameKey(selectedFrame.parentKey ?? DEBUGGER_ROOT_FRAME_KEY)}
                    aria-label={t('chat.debug.backToParent')}
                  >
                    <ChevronLeftIcon fontSize="small" />
                  </IconButton>
                </Tooltip>
              )}
              {selectedFramePath.map((frame, index) => (
                <React.Fragment key={frame.key}>
                  {index > 0 && <ChevronRightIcon color="disabled" fontSize="small" />}
                  <Button
                    size="small"
                    variant={frame.key === selectedFrame.key ? 'contained' : 'text'}
                    onClick={() => setSelectedFrameKey(frame.key)}
                    sx={{ minWidth: 0, whiteSpace: 'nowrap', textTransform: 'none' }}
                  >
                    {frameLabel(frame)}
                  </Button>
                </React.Fragment>
              ))}
            </Box>
            {frameState.order.length > 1 && (
              <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5, mt: 0.25, overflowX: 'auto' }}>
                <Typography variant="caption" color="textSecondary" sx={{ flexShrink: 0 }}>{t('chat.debug.frames')}</Typography>
                {frameState.order.slice(1).map(key => {
                  const frame = frameState.frames[key];
                  return (
                    <Button
                      key={key}
                      size="small"
                      variant={frame.key === selectedFrame.key ? 'outlined' : 'text'}
                      color={frame.status === 'error' ? 'error' : 'inherit'}
                      onClick={() => setSelectedFrameKey(frame.key)}
                      sx={{ minWidth: 0, py: 0, whiteSpace: 'nowrap', textTransform: 'none', fontSize: '0.7rem' }}
                    >
                      {frameLabel(frame)} · {frame.status}
                    </Button>
                  );
                })}
              </Box>
            )}
          </Box>
          {childFlowNotice && (
            <Alert
              severity={selectedFlowEntry ? 'warning' : 'info'}
              sx={{ m: 1, mb: 0, py: 0, flexShrink: 0 }}
            >
              {childFlowNotice}
            </Alert>
          )}
          <Box
            sx={{
              flexGrow: 1,
              minHeight: 0,
              position: 'relative',
              // Breakpoint styling lives here (not in inline node styles) so it
              // can add a marker pseudo-element and survive the current-node /
              // live-activity borders.
              '& .react-flow__node.flujo-breakpoint': {
                outline: `3px solid ${theme.palette.error.main}`,
                outlineOffset: '2px',
                borderRadius: '8px',
                boxShadow: `0 0 0 7px ${alpha(theme.palette.error.main, 0.16)}, 0 0 14px ${alpha(theme.palette.error.main, 0.5)}`,
              },
              '& .react-flow__node.flujo-breakpoint::before': {
                content: '""',
                position: 'absolute',
                top: '-11px',
                left: '-11px',
                width: '16px',
                height: '16px',
                borderRadius: '50%',
                backgroundColor: theme.palette.error.main,
                border: `2px solid ${theme.palette.background.paper}`,
                boxShadow: `0 0 8px ${theme.palette.error.main}`,
                zIndex: 12,
                pointerEvents: 'none',
              },
              ...boundaryHandleSelectors,
            }}
            onContextMenu={(e) => {
              // Right-click anywhere on the canvas surface (including gaps that
              // ReactFlow's own pane handler misses) opens the menu.
              if (!(e.target as HTMLElement).closest('.react-flow__node')) handlePaneContextMenu(e);
            }}
          >
            {flowLoading ? (
              <Box sx={{ display: 'flex', justifyContent: 'center', alignItems: 'center', height: '100%' }}>
                <CircularProgress />
              </Box>
            ) : flowError ? (
              <Alert severity="error" sx={{ margin: 2 }}>{flowError}</Alert>
            ) : (
              <NamesContext value={names}><ReactFlowProvider>
                <ReactFlow
                  nodes={displayNodes}
                  edges={displayEdges}
                  onNodesChange={onNodesChange}
                  onEdgesChange={onEdgesChange}
                  nodeTypes={nodeTypes}
                  edgeTypes={edgeTypes}
                  fitView
                  attributionPosition="bottom-right"
                  nodesDraggable={false}
                  nodesConnectable={false}
                  elementsSelectable={false}
                  panOnDrag
                  zoomOnScroll
                  zoomOnPinch
                  zoomOnDoubleClick={false}
                  onNodeClick={(e, node) => {
                    e.preventDefault();
                    const breakpointKey = breakpointKeyForNode(node);
                    if (onToggleBreakpoint && breakpointKey) onToggleBreakpoint(breakpointKey);
                  }}
                  onNodeContextMenu={handleNodeContextMenu}
                  onPaneContextMenu={handlePaneContextMenu}
                  onEdgeClick={(e) => e.preventDefault()}
                  onPaneClick={() => {}}
                />
              </ReactFlowProvider></NamesContext>
            )}
            <Menu
              open={!!bpMenu}
              onClose={closeBpMenu}
              anchorReference="anchorPosition"
              anchorPosition={bpMenu ? { top: bpMenu.y, left: bpMenu.x } : undefined}
            >
              {bpMenu?.nodeLabel && (
                <MenuItem
                  onClick={() => { if (bpMenu.breakpointKey) onToggleBreakpoint?.(bpMenu.breakpointKey); closeBpMenu(); }}
                  disabled={!onToggleBreakpoint || !bpMenu.breakpointKey}
                >
                  <ListItemIcon>
                    {bpMenu.breakpointKey && activeBreakpoints.includes(bpMenu.breakpointKey) ? <RemoveCircleOutlineIcon fontSize="small" color="error" /> : <FiberManualRecordIcon fontSize="small" color={bpMenu.breakpointKey ? 'error' : 'disabled'} />}
                  </ListItemIcon>
                  <ListItemText
                    primary={bpMenu.breakpointKey && activeBreakpoints.includes(bpMenu.breakpointKey)
                      ? t('chat.debug.menu.removeBreakpoint')
                      : t('chat.debug.menu.addBreakpoint')}
                    secondary={bpMenu.unavailableReason || bpMenu.nodeLabel}
                  />
                </MenuItem>
              )}
              <MenuItem onClick={toggleToolBreakpoint} disabled={!onSetBreakpoints}>
                <ListItemIcon>
                  <BuildOutlinedIcon fontSize="small" color={toolBreakOn ? 'error' : 'inherit'} />
                </ListItemIcon>
                <ListItemText
                  primary={toolBreakOn ? t('chat.debug.menu.toolBreakpointOff') : t('chat.debug.menu.toolBreakpointOn')}
                  secondary={t('chat.debug.menu.toolBreakpointHelp')}
                />
              </MenuItem>
              <MenuItem onClick={clearAllBreakpoints} disabled={!onSetBreakpoints || activeBreakpoints.length === 0}>
                <ListItemIcon>
                  <DeleteSweepOutlinedIcon fontSize="small" />
                </ListItemIcon>
                <ListItemText primary={t('chat.debug.menu.clearAll')} />
              </MenuItem>
            </Menu>
          </Box>
        </Box>
      </Box>
    </Box>
  );

  const detailBody = (
    <Box>
      {debugBoundary && (
        <Box data-testid="debug-boundary-detail" sx={{ mb: currentStepData ? 2 : 0 }}>
          <Alert
            severity={debugBoundary.phase === 'before' ? 'warning' : 'success'}
            variant="outlined"
            sx={{ alignItems: 'flex-start' }}
          >
            <Box sx={{ display: 'flex', flexDirection: 'column', gap: 0.5, minWidth: 0 }}>
              <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.75, flexWrap: 'wrap' }}>
                <Chip
                  size="small"
                  color={debugBoundary.phase === 'before' ? 'warning' : 'success'}
                  label={debugBoundary.phase.toUpperCase()}
                />
                <Typography variant="subtitle2">{boundaryTitle}</Typography>
              </Box>
              {debugBoundary.edgeId && (
                <Typography variant="caption" sx={{ wordBreak: 'break-all' }}>
                  {t('chat.debug.boundary.edge')}: {debugBoundary.edgeId}
                </Typography>
              )}
              <Typography variant="caption" color="text.secondary">
                {debugBoundary.targetNodeId
                  ? `${debugBoundary.nodeId ?? '?'} → ${debugBoundary.targetNodeId}`
                  : debugBoundary.nodeId ?? t('chat.debug.boundary.noNode')}
              </Typography>
              <Typography variant="caption" color="text.secondary">
                {t('chat.debug.boundary.conversationCount', {
                  count: debugBoundary.stateSnapshot.messageCount,
                })}
              </Typography>
            </Box>
          </Alert>

          {!!debugBoundary.toolCalls?.length && (
            <Accordion defaultExpanded sx={{ mt: 1, boxShadow: 'none', '&:before': { display: 'none' } }}>
              <AccordionSummary expandIcon={<ExpandMoreIcon />} sx={{ minHeight: '36px', '& .MuiAccordionSummary-content': { margin: '8px 0' } }}>
                <Typography variant="caption">{t('chat.debug.boundary.parameters')}</Typography>
              </AccordionSummary>
              <AccordionDetails sx={{ p: 0, display: 'flex', flexDirection: 'column', gap: 1 }}>
                {debugBoundary.toolCalls.map(call => (
                  <Box key={call.id} sx={{ minWidth: 0 }}>
                    <Typography variant="caption" sx={{ fontWeight: 700, wordBreak: 'break-all' }}>
                      {call.function.name}
                    </Typography>
                    <pre style={RAW}>{formatToolArguments(call.function.arguments)}</pre>
                  </Box>
                ))}
              </AccordionDetails>
            </Accordion>
          )}

          {debugBoundary.modelInput && (
            <Accordion sx={{ boxShadow: 'none', '&:before': { display: 'none' } }}>
              <AccordionSummary expandIcon={<ExpandMoreIcon />} sx={{ minHeight: '36px', '& .MuiAccordionSummary-content': { margin: '8px 0' } }}>
                <Typography variant="caption">{t('chat.debug.boundary.modelInput')}</Typography>
              </AccordionSummary>
              <AccordionDetails sx={{ p: 0 }}>
                <pre style={RAW}>{JSON.stringify(debugBoundary.modelInput, null, 2)}</pre>
              </AccordionDetails>
            </Accordion>
          )}

          <Accordion sx={{ boxShadow: 'none', '&:before': { display: 'none' } }}>
            <AccordionSummary expandIcon={<ExpandMoreIcon />} sx={{ minHeight: '36px', '& .MuiAccordionSummary-content': { margin: '8px 0' } }}>
              <Typography variant="caption">{t('chat.debug.boundary.state')}</Typography>
            </AccordionSummary>
            <AccordionDetails sx={{ p: 0 }}>
              <pre style={RAW}>{JSON.stringify(debugBoundary.stateSnapshot, null, 2)}</pre>
            </AccordionDetails>
          </Accordion>
        </Box>
      )}
      {currentStepData ? (
        <Box>
          <Typography variant="body2"><b>{t('chat.debug.node')}</b> {currentStepData.nodeName} ({currentStepData.nodeId})</Typography>
          <Typography variant="body2"><b>{t('chat.debug.type')}</b> {currentStepData.nodeType}</Typography>
          <Typography variant="body2"><b>{t('chat.debug.timestamp')}</b> {formatLocalizedDate(new Date(currentStepData.timestamp), { dateStyle: 'medium', timeStyle: 'medium' })}</Typography>
          <Typography variant="body2"><b>{t('chat.debug.actionTaken')}</b> {currentStepData.actionTaken}</Typography>

          {/* Model Input is rendered in the regular chat's model-input view. The
              raw JSON accordions below remain as the power-user fallback. */}

          {/* Accordion for Prep Result */}
          <Accordion sx={{ mt: 2, boxShadow: 'none', '&:before': { display: 'none' } }}>
            <AccordionSummary expandIcon={<ExpandMoreIcon />} sx={{ minHeight: '36px', '& .MuiAccordionSummary-content': { margin: '8px 0' } }}>
              <Typography variant="caption">{t('chat.debug.prepResult')}</Typography>
            </AccordionSummary>
            <AccordionDetails sx={{ p: 0 }}>
              <pre style={RAW}>{JSON.stringify(currentStepData.prepResultSnapshot, null, 2)}</pre>
            </AccordionDetails>
          </Accordion>

          {/* Accordion for Exec Result with Error Handling */}
          <Accordion sx={{ boxShadow: 'none', '&:before': { display: 'none' } }}>
            <AccordionSummary expandIcon={<ExpandMoreIcon />} sx={{ minHeight: '36px', '& .MuiAccordionSummary-content': { margin: '8px 0' } }}>
              <Typography variant="caption" color={execResultSnapshot?.success === false ? 'error' : 'inherit'}>
                {execResultSnapshot?.success === false ? t('chat.debug.execResultError') : t('chat.debug.execResult')}
              </Typography>
            </AccordionSummary>
            <AccordionDetails sx={{ p: 0 }}>
              {execResultSnapshot?.success === false ? (
                <Box sx={{ p: 1, background: theme.palette.error.light, borderRadius: 1 }}>
                  <Typography variant="body2" color="error" gutterBottom>
                    <b>{t('chat.debug.error')}</b>{' '}
                    {typeof execResultSnapshot.error === 'string' ? execResultSnapshot.error : t('chat.debug.unknownError')}
                  </Typography>
                  {execResultSnapshot.errorDetails !== undefined && (
                     <pre style={RAW}>{JSON.stringify(execResultSnapshot.errorDetails, null, 2)}</pre>
                  )}
                </Box>
              ) : (
                <pre style={RAW}>{JSON.stringify(currentStepData.execResultSnapshot, null, 2)}</pre>
              )}
            </AccordionDetails>
          </Accordion>

          {/* Accordion for State Before */}
          <Accordion sx={{ boxShadow: 'none', '&:before': { display: 'none' } }}>
            <AccordionSummary expandIcon={<ExpandMoreIcon />} sx={{ minHeight: '36px', '& .MuiAccordionSummary-content': { margin: '8px 0' } }}>
              <Typography variant="caption">{t('chat.debug.stateBefore')}</Typography>
            </AccordionSummary>
            <AccordionDetails sx={{ p: 0 }}>
              <pre style={RAW}>{JSON.stringify(currentStepData.stateBefore, null, 2)}</pre>
            </AccordionDetails>
          </Accordion>

          {/* Accordion for State After */}
          <Accordion sx={{ boxShadow: 'none', '&:before': { display: 'none' } }}>
            <AccordionSummary expandIcon={<ExpandMoreIcon />} sx={{ minHeight: '36px', '& .MuiAccordionSummary-content': { margin: '8px 0' } }}>
              <Typography variant="caption">{t('chat.debug.stateAfter')}</Typography>
            </AccordionSummary>
            <AccordionDetails sx={{ p: 0 }}>
              <pre style={RAW}>{JSON.stringify(currentStepData.stateAfter, null, 2)}</pre>
            </AccordionDetails>
          </Accordion>
        </Box>
      ) : !debugBoundary ? (
        <Typography variant="body2" color="textSecondary">{t('chat.debug.selectStep')}</Typography>
      ) : null}

      {/* Run data (Tier 3): the run-scoped resources captured so far —
          auto-captured tool results, captureResource outputs, links.
          Read again whenever the debugger stops somewhere else. */}
      <Accordion defaultExpanded sx={{ mt: 2, boxShadow: 'none', '&:before': { display: 'none' } }}>
        <AccordionSummary expandIcon={<ExpandMoreIcon />} sx={{ minHeight: '36px', '& .MuiAccordionSummary-content': { margin: '8px 0' } }}>
          <Typography variant="caption">{t('chat.debug.runData')}</Typography>
        </AccordionSummary>
        <AccordionDetails sx={{ p: 0 }}>
          <RunResourcesPanel
            conversationId={conversationId}
            refreshToken={(debugState.executionTrace?.length ?? 0) + (debugState.debugBoundary?.index ?? 0)}
          />
        </AccordionDetails>
      </Accordion>
    </Box>
  );

  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0 }}>
      <Box sx={{ flex: 1, minHeight: 0, overflowY: 'auto' }}>
        <Box sx={{ pb: 1 }}>
            <Typography variant="caption" color="textSecondary" sx={{ display: "block" }}>
              {t('chat.debug.breakpointHelp')}
              {activeBreakpoints.length > 0 ? ` · ${tp('chat.debug.activeBreakpoints', activeBreakpoints.length)}` : ''}
            </Typography>
            {/* Legend + the breakpoints that have no node to sit on (tool
                breakpoints), so an armed tool break is never invisible. */}
            {activeBreakpoints.length > 0 && (
              <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5, mt: 0.5, flexWrap: 'wrap' }}>
                {nodeBreakpoints(activeBreakpoints).length > 0 && (
                  <Chip
                    size="small"
                    variant="outlined"
                    color="error"
                    icon={<FiberManualRecordIcon />}
                    label={tp('chat.debug.nodeBreakpoints', nodeBreakpoints(activeBreakpoints).length)}
                  />
                )}
                {toolBreakpointNames(activeBreakpoints).map(name => (
                  <Chip
                    key={name}
                    size="small"
                    variant="outlined"
                    color="error"
                    icon={<BuildOutlinedIcon />}
                    label={name === '*' ? t('chat.debug.anyToolBreakpoint') : name}
                    onDelete={onSetBreakpoints
                      ? () => onSetBreakpoints(activeBreakpoints.filter(b => b !== `tool:${name}`))
                      : undefined}
                  />
                ))}
                {toolNodeBreakpointIds(activeBreakpoints).map(nodeId => (
                  <Chip
                    key={`tool-node:${nodeId}`}
                    size="small"
                    variant="outlined"
                    color="error"
                    icon={<BuildOutlinedIcon />}
                    label={t('chat.debug.toolNodeBreakpoint', { id: nodeId.slice(0, 8) })}
                    onDelete={onSetBreakpoints
                      ? () => onSetBreakpoints(activeBreakpoints.filter(b => b !== `${TOOL_NODE_BREAKPOINT_PREFIX}${nodeId}`))
                      : undefined}
                  />
                ))}
              </Box>
            )}
        </Box>
        {trackerBody}
        {detailBody}
      </Box>
       <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1, py: 1 }}>
            <Button variant="outlined" size="small" onClick={handlePreviousStep} disabled={isLoading || currentStepIndex <= 0}>
                {t('chat.debug.previous')}
            </Button>
            <Button variant="contained" size="small" onClick={handleNextStep} disabled={isLoading || (currentStepIndex === -1 && !debugBoundary)}>
                {/* Adjust button text based on whether we are at the end of the current trace */}
                {debugState.executionTrace && currentStepIndex < debugState.executionTrace.length - 1 ? t('chat.debug.nextTrace') : t('chat.debug.stepNext')}
            </Button>
            <Button variant="contained" color="secondary" size="small" onClick={onContinue} disabled={isLoading}>
                {t('chat.debug.continue')}
            </Button>
            <Button variant="outlined" color="error" size="small" onClick={onCancel}>{t('chat.debug.stop')}</Button>
       </Box>
    </Box>
  );
};

export default DebuggerCanvas;
