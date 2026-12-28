"use client";

import React, { useState, useEffect, useMemo } from 'react';
import { Box, CircularProgress, Alert } from '@mui/material';
import { useTheme } from '@mui/material/styles';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { ReactFlow, useNodesState, useEdgesState, Node, Edge, ReactFlowProvider } from '@xyflow/react';
import { Flow } from '@/shared/types/flow';
import { createLogger } from '@/utils/logger';
import ReadableView from '@/frontend/components/Flow/FlowManager/FlowBuilder/Canvas/components/ReadableView';
import { ARROW, nodeTypes, edgeTypes } from '@/frontend/components/Flow/FlowManager/FlowBuilder/Canvas/stepTypes';
import { NamesContext, useNames } from '@/frontend/components/Flow/FlowManager/FlowBuilder/CustomNodes/names';
import { useTimeout } from '@/frontend/hooks/timing';
import { loadChatAgent } from './chatAgent';
import { useKeyedState } from '@/frontend/hooks/useKeyedState';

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
  /** The step that works right now. */
  workingNodeId?: string;
}

/** The way the work took through the steps of its agent. Steps it came to have a frame in colour. */
const ExecutedFlowPanel: React.FC<ExecutedFlowPanelProps> = ({
  conversationId,
  flowId,
  agentRevision,
  executedNodeIds,
  workingNodeId,
}) => {
  const { t } = useI18n();
  const names = useNames();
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
        selectable: false,
        connectable: false,
      })));
      setEdges(flowDefinition.edges.map(edge => ({ ...edge, selectable: false, markerEnd: ARROW, markerStart: edge.markerStart && ARROW })));
    }
  }, [flowDefinition, setNodes, setEdges]);

  const executedSet = useMemo(() => new Set(executedNodeIds), [executedNodeIds]);
  const focus = workingNodeId ?? executedNodeIds.at(-1);

  const displayNodes = useMemo(() => nodes.map((node: Node) => {
    const { primary, success } = theme.palette;
    const frame = node.id === workingNodeId ? primary : executedSet.has(node.id) ? success : undefined;
    return { ...node, style: { ...node.style, borderRadius: theme.shape.borderRadius, outline: frame && `2px solid ${frame.main}` } };
  }), [nodes, executedSet, workingNodeId, theme]);

  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', height: '100%', minWidth: 0 }}>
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
          <NamesContext value={names}><ReactFlowProvider>
            <ReactFlow
              nodes={displayNodes}
              edges={edges}
              onNodesChange={onNodesChange}
              onEdgesChange={onEdgesChange}
              nodeTypes={nodeTypes}
              edgeTypes={edgeTypes}
              defaultMarkerColor={theme.palette.text.secondary}
              attributionPosition="bottom-right"
              proOptions={{ hideAttribution: true }}
              nodesDraggable={false}
              nodesConnectable={false}
              elementsSelectable={false}
              edgesFocusable={false}
              panOnDrag
              zoomOnScroll
              zoomOnPinch
              zoomOnDoubleClick={false}
            >
              <ReadableView key={focus} focus={focus} />
            </ReactFlow>
          </ReactFlowProvider></NamesContext>
        )}
      </Box>
    </Box>
  );
};

export default ExecutedFlowPanel;
