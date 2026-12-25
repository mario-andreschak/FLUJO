"use client";

// ExecutedFlowPanel (issue #213)
// -----------------------------------------------------------------------------
// A lightweight, read-only "path view" for the Chat UI: it renders the flow of
// the current conversation and highlights the nodes that were actually executed
// (green) while de-emphasising the ones that were not (dimmed). It is a
// stripped-down cousin of the Debugger's canvas — no execution-tracker list, no
// step/detail inspector, no conversation-plumbing view, no stepping controls.
//
// Data-flow is intentionally trivial: the caller derives `executedNodeIds`
// (from the execution tracker / trace / per-message processNodeId) and passes
// them in. For a branching flow only the branch actually taken is highlighted
// because only visited node ids appear in that set.

import React, { useState, useEffect, useMemo } from 'react';
import { Box, Typography, CircularProgress, Alert, IconButton, Tooltip } from '@mui/material';
import CloseIcon from '@mui/icons-material/Close';
import { useTheme } from '@mui/material/styles';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { ReactFlow, useNodesState, useEdgesState, Node, Edge, ReactFlowProvider } from '@xyflow/react';
import { Flow } from '@/shared/types/flow';
import { createLogger } from '@/utils/logger';
import { nodeTypes, edgeTypes } from '@/frontend/components/Flow/FlowManager/FlowBuilder/Canvas/stepTypes';
import { LiveActivity, LIVE_HIGHLIGHT_TTL_MS } from '@/utils/shared/liveActivity';
import { useInterval, useTimeout } from '@/frontend/hooks/timing';
import { loadChatAgent } from './chatAgent';
import { useKeyedState } from './hooks/useKeyedState';
import { ActionIcon } from '@/frontend/components/shared/actionIcons';

const log = createLogger('frontend/components/Chat/ExecutedFlowPanel');

const LOAD_RETRY_MS = 5_000;

interface ChatAgent {
  flow?: Flow;
  problem?: 'chat.executed.notFound' | 'chat.executed.noAgent' | 'chat.executed.loadFailed';
}

interface ExecutedFlowPanelProps {
  conversationId: string;
  flowId: string | null;
  /** The agent is read again when this changes: a run started or ended, or the server confirmed another agent. */
  agentRevision?: string;
  /** Node ids that were actually executed in this conversation. */
  executedNodeIds: string[];
  /** Optional live activity from the SSE stream: briefly pulses the currently
   *  running node while a run is in progress. Absent ⇒ post-hoc summary only. */
  liveActivity?: LiveActivity;
  /** Independently selected node for current-state model-input preview. */
  selectedNodeId?: string | null;
  /** Select an executed node without enabling graph editing. */
  onSelectNode?: (nodeId: string) => void;
  /** Hides the panel. Without it the path stands in a panel that has its own title and way back. */
  onClose?: () => void;
}

const ExecutedFlowPanel: React.FC<ExecutedFlowPanelProps> = ({
  conversationId,
  flowId,
  agentRevision,
  executedNodeIds,
  liveActivity,
  selectedNodeId,
  onSelectNode,
  onClose,
}) => {
  const { t } = useI18n();
  const theme = useTheme();
  const [agent, setAgent] = useKeyedState<ChatAgent>(conversationId, {});
  const flowDefinition = agent.flow;
  const [retries, setRetries] = useState(0);
  useTimeout(() => setRetries(count => count + 1), agent.problem === 'chat.executed.loadFailed' ? LOAD_RETRY_MS : null, retries);
  const [nodes, setNodes, onNodesChange] = useNodesState<Node>([]);
  const [edges, setEdges, onEdgesChange] = useEdgesState<Edge>([]);

  useEffect(() => {
    let cancelled = false;
    loadChatAgent(conversationId, flowId).then(
      flow => {
        if (!cancelled) setAgent(flow ? { flow } : { problem: flowId ? 'chat.executed.notFound' : 'chat.executed.noAgent' });
      },
      error => {
        log.warn('Could not load the agent of the chat', error);
        if (!cancelled) setAgent(shown => ({ ...shown, problem: 'chat.executed.loadFailed' }));
      },
    );
    return () => { cancelled = true; };
  }, [conversationId, flowId, agentRevision, retries, setAgent]);

  // Feed the flow into React Flow with all interactivity disabled (read-only).
  useEffect(() => {
    if (flowDefinition) {
      setNodes(flowDefinition.nodes.map(node => ({
        ...node,
        draggable: false,
        selectable: true,
        connectable: false,
      })));
      setEdges(flowDefinition.edges.map(edge => ({ ...edge, selectable: false })));
    }
  }, [flowDefinition, setNodes, setEdges]);

  const executedSet = useMemo(() => new Set(executedNodeIds), [executedNodeIds]);

  // Decay repaint for the optional live pulse: while any live-activity node
  // entry is younger than the TTL, a low-frequency interval bumps `now` so the
  // pulse fades; it self-stops once everything has aged out.
  const [now, setNow] = useState<number>(() => Date.now());
  // Each new activity map starts the fade again.
  const [fading, setFading] = useKeyedState(liveActivity, Boolean(liveActivity));
  useInterval(() => {
    const current = Date.now();
    setNow(current);
    const young = !!liveActivity
      && Object.values(liveActivity.byNode).some(e => current - e.ts < LIVE_HIGHLIGHT_TTL_MS);
    if (!young) setFading(false);
  }, fading ? 350 : null);

  // Derived nodes for display: executed nodes get a green border + soft glow;
  // the currently-running node (live) pulses in the primary colour; every other
  // node is dimmed so the taken path stands out. Computed, not stateful, to
  // avoid render loops (same pattern as DebuggerCanvas).
  const displayNodes = useMemo(() => {
    return nodes.map((node: Node) => {
      const isExecuted = executedSet.has(node.id);
      const isSelected = node.id === selectedNodeId;
      const liveEntry = liveActivity?.byNode[node.id];
      const isLive = !!liveEntry && now - liveEntry.ts < LIVE_HIGHLIGHT_TTL_MS;
      return {
        ...node,
        selected: isSelected,
        selectable: isExecuted,
        ariaLabel: isExecuted
          ? t('chat.preview.selectNode', { node: String(node.data?.label ?? node.id) })
          : undefined,
        style: {
          ...node.style,
          opacity: isExecuted || isLive ? 1 : 0.4,
          cursor: isExecuted ? 'pointer' : 'default',
          border: isSelected
            ? `3px solid ${theme.palette.secondary.main}`
            : isLive
              ? `2px solid ${theme.palette.primary.main}`
              : isExecuted
                ? `2px solid ${theme.palette.success.main}`
                : `1px solid ${theme.palette.divider}`,
          boxShadow: isSelected
            ? `0 0 12px ${theme.palette.secondary.light}`
            : isLive
              ? `0 0 10px ${theme.palette.primary.light}`
              : isExecuted
                ? `0 0 8px ${theme.palette.success.light}`
                : undefined,
        },
      };
    });
  }, [nodes, executedSet, selectedNodeId, liveActivity, now, theme, t]);

  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', height: '100%', borderLeft: onClose ? 1 : 0, borderColor: 'divider', minWidth: 0 }}>
      {onClose && <Box
        sx={{
          display: 'flex',
          alignItems: 'center',
          gap: 1,
          px: 1.5,
          py: 1,
          borderBottom: 1,
          borderColor: 'divider',
          flexShrink: 0,
        }}
      >
        <ActionIcon.ShowSteps fontSize="small" color="action" />
        <Typography variant="subtitle2" sx={{ flex: 1, minWidth: 0 }} noWrap>
          {t('chat.executed.title')}
        </Typography>
        <Tooltip title={t('chat.executed.hide')}>
          <IconButton size="small" onClick={onClose} aria-label={t('chat.executed.hide')}>
            <CloseIcon fontSize="small" />
          </IconButton>
        </Tooltip>
      </Box>}
      <Box sx={{ flex: 1, minHeight: 0, position: 'relative' }}>
        {!flowDefinition ? (
          agent.problem ? (
            <Alert severity="info" sx={{ m: 2 }}>{t(agent.problem)}</Alert>
          ) : (
            <Box sx={{ display: 'flex', justifyContent: 'center', alignItems: 'center', height: '100%' }}>
              <CircularProgress />
            </Box>
          )
        ) : (
          <ReactFlowProvider>
            <ReactFlow
              nodes={displayNodes}
              edges={edges}
              onNodesChange={onNodesChange}
              onEdgesChange={onEdgesChange}
              nodeTypes={nodeTypes}
              edgeTypes={edgeTypes}
              fitView
              attributionPosition="bottom-right"
              nodesDraggable={false}
              nodesConnectable={false}
              elementsSelectable
              onNodeClick={(_event, node) => {
                if (executedSet.has(node.id)) onSelectNode?.(node.id);
              }}
              panOnDrag
              zoomOnScroll
              zoomOnPinch
              zoomOnDoubleClick={false}
            />
          </ReactFlowProvider>
        )}
      </Box>
    </Box>
  );
};

export default ExecutedFlowPanel;
