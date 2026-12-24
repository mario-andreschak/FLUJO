'use client';

import { useEffect, useMemo, useState } from 'react';
import { Box, useMediaQuery, useTheme } from '@mui/material';
import {
  ConnectionLineType, ConnectionMode, MarkerType, Panel, ReactFlow, ReactFlowProvider, useReactFlow, useReactFlowStoreApi,
  type Edge, type OnConnectEnd,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { QuietButton, type MoreMenuItem } from '@/frontend/components/ui';
import { EDGE_WAYPOINT_EVENT, type EdgeWaypointEventDetail } from '@/frontend/components/Flow/FlowManager/FlowBuilder/CustomEdges/FlowEdgeBase';
import { CanvasControls } from '@/frontend/components/Flow/FlowManager/FlowBuilder/Canvas/components/CanvasControls';
import { edgeTypes, nodeTypes } from '@/frontend/components/Flow/FlowManager/FlowBuilder/Canvas/stepTypes';
import { isConnectionAllowed } from '@/frontend/components/Flow/FlowManager/FlowBuilder/Canvas/utils/edgeUtils';
import { computeAutoLayout } from '@/frontend/components/Flow/FlowManager/FlowBuilder/Canvas/utils/autoLayout';
import { directConfigurationTargetFor, shouldOpenNodePicker } from '@/frontend/components/Flow/FlowManager/FlowBuilder/Canvas/utils/nodePickerGate';
import { FLOW_QUICK_CONNECT_EVENT, type FlowQuickConnectEventDetail } from '@/frontend/components/Flow/FlowManager/FlowBuilder/CustomNodes';
import { FlowNamesContext } from '@/frontend/components/Flow/FlowManager/FlowBuilder/CustomNodes/flowNamesContext';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useAnimationFrame } from '@/frontend/hooks/timing';
import { useLatest } from '@/frontend/hooks/useLatest';
import type { FlowNode, NodeType } from '@/shared/types/flow';
import { validTargetTypesFor } from '@/utils/shared/connectionRules';
import AddStep from '../steps/AddStep';
import { useAgentEditor } from '../steps/editor';
import { useStepActions } from '../steps/useStepActions';
import { copySteps, hasCopiedSteps, pasteSteps } from './mapClipboard';
import { addConnected, canGoBothWays, connectSteps, hasItsOnlyWay, placeBeside, removeFromMap, setBothWays, type Origin } from './mapEdits';
import MapMenu, { KindLabel, type FollowingKind, type MapPoint } from './MapMenu';
import { useMapSteps } from './useMapSteps';

/** An automation is added on its own page, and an agent starts in one place. */
const canFollow = (type: NodeType): type is FollowingKind => type !== 'trigger' && type !== 'start';

type OpenMenu = { at: MapPoint } & (
  | { kind: 'follow'; origin: Origin; position: MapPoint }
  | { kind: 'step' | 'way'; id: string }
  | { kind: 'map' }
  | { kind: 'several' }
);

/** The steps on a map, for agents whose ways cross and for people who like to draw. The panel beside it is the same as beside the list. */
export default function MapView({ shown }: { shown?: string }) {
  return <ReactFlowProvider><TheMap shown={shown} /></ReactFlowProvider>;
}

function TheMap({ shown }: { shown?: string }) {
  const { t } = useI18n();
  const theme = useTheme();
  const isSmall = useMediaQuery(theme.breakpoints.down('sm'), { noSsr: true });
  const editor = useAgentEditor();
  const { agent, change, open, agents } = editor;
  const actionsFor = useStepActions();
  const steps = useMapSteps({ agent, change, shown });
  const { screenToFlowPosition, fitView } = useReactFlow();
  const store = useReactFlowStoreApi<FlowNode, Edge>();
  const onNextFrame = useAnimationFrame();
  const [menu, setMenu] = useState<OpenMenu>();
  const names = useMemo(() => new Map(agents?.map(({ id, name }) => [id, name])), [agents]);

  const follow = (type: NodeType, origin: Origin, position: MapPoint) => {
    const { agent: next, step } = addConnected(agent, type, origin, position);
    change(() => next);
    open(step.id);
  };
  const askWhatFollows = (origin: Origin, position: MapPoint, at: MapPoint) => {
    const type = agent.nodes.find(({ id }) => id === origin.nodeId)?.data.type as NodeType | undefined;
    const only = directConfigurationTargetFor(type, origin.handleId);
    if (only) follow(only, origin, position);
    else setMenu({ kind: 'follow', origin, position, at });
  };
  const remove = (nodeIds: readonly string[], edgeIds: readonly string[]) => change(current => removeFromMap(current, nodeIds, edgeIds));
  const paste = () => {
    const { agent: next, ids } = pasteSteps(agent);
    if (!ids.length) return;
    change(() => next);
    steps.select(ids);
  };

  const events = useLatest({
    connect: ({ nodeId, handleId, side, clientX, clientY }: FlowQuickConnectEventDetail) => {
      const node = agent.nodes.find(({ id }) => id === nodeId);
      if (node && !hasItsOnlyWay(agent, nodeId)) askWhatFollows({ nodeId, handleId }, placeBeside(node, side), { x: clientX, y: clientY });
    },
    bend: ({ edgeId, waypoints }: EdgeWaypointEventDetail) => change(current => ({ ...current, edges: current.edges.map(edge => {
      if (edge.id !== edgeId) return edge;
      const { waypoint: _old, ...data } = edge.data ?? {};
      return { ...edge, data: { ...data, waypoints: waypoints ?? undefined } };
    }) }), `bend:${edgeId}`),
  });
  useEffect(() => {
    const onConnect = (event: Event) => events.current.connect((event as CustomEvent<FlowQuickConnectEventDetail>).detail);
    const onBend = (event: Event) => events.current.bend((event as CustomEvent<EdgeWaypointEventDetail>).detail);
    document.addEventListener(FLOW_QUICK_CONNECT_EVENT, onConnect);
    document.addEventListener(EDGE_WAYPOINT_EVENT, onBend);
    return () => {
      document.removeEventListener(FLOW_QUICK_CONNECT_EVENT, onConnect);
      document.removeEventListener(EDGE_WAYPOINT_EVENT, onBend);
    };
  }, [events]);

  const onConnectEnd: OnConnectEnd = (event, { fromNode, fromHandle, toHandle }) => {
    if (!fromNode || !fromHandle?.id || !shouldOpenNodePicker({
      fromNodeType: fromNode.type, fromHandleType: fromHandle.type, fromHandleId: fromHandle.id, landedOnHandle: Boolean(toHandle),
      droppedOnPane: Boolean((event.target as Element | null)?.closest('.react-flow__pane')), subflowHasOutgoing: hasItsOnlyWay(agent, fromNode.id),
    })) return;
    const { clientX: x, clientY: y } = 'changedTouches' in event ? event.changedTouches[0] : event;
    askWhatFollows({ nodeId: fromNode.id, handleId: fromHandle.id }, screenToFlowPosition({ x, y }), { x, y });
  };

  const openMenu = (event: { preventDefault: () => void; clientX: number; clientY: number }, what: { kind: 'step' | 'way'; id: string } | { kind: 'map' } | { kind: 'several' }) => {
    event.preventDefault();
    setMenu({ ...what, at: { x: event.clientX, y: event.clientY } });
  };
  const itemsOf = (current: OpenMenu | undefined): MoreMenuItem[] => {
    const pasteItem = hasCopiedSteps() ? [{ key: 'paste', label: t('agentEdit.paste'), onSelect: paste }] : [];
    if (!current) return [];
    if (current.kind === 'follow') {
      const type = agent.nodes.find(({ id }) => id === current.origin.nodeId)?.data.type as NodeType | undefined;
      return validTargetTypesFor(type, current.origin.handleId).filter(canFollow)
        .map(kind => ({ key: kind, label: <KindLabel type={kind} />, onSelect: () => follow(kind, current.origin, current.position) }));
    }
    if (current.kind === 'map') return pasteItem;
    if (current.kind === 'several') return [
      { key: 'copy', label: t('agentEdit.copy'), onSelect: () => { copySteps(agent, steps.chosenSteps); } },
      { key: 'remove', label: t('agentEdit.remove'), onSelect: () => remove(steps.chosenSteps, steps.chosenWays) },
    ];
    if (current.kind === 'way') {
      const edge = agent.edges.find(({ id }) => id === current.id);
      const isBoth = (edge?.data as { bidirectional?: boolean } | undefined)?.bidirectional === true;
      return edge ? [
        ...(canGoBothWays(agent, edge) ? [{ key: 'both', label: t(isBoth ? 'agentEdit.way.oneWay' : 'agentEdit.way.bothWays'), onSelect: () => change(now => setBothWays(now, edge.id, !isBoth)) }] : []),
        { key: 'remove', label: t('agentEdit.remove'), onSelect: () => remove([], [edge.id]) },
      ] : [];
    }
    const step = agent.nodes.find(({ id }) => id === current.id);
    if (!step || step.data.type === 'start') return pasteItem;
    return [{ key: 'copy-step', label: t('agentEdit.copy'), onSelect: () => { copySteps(agent, [step.id]); } }, ...pasteItem, ...actionsFor(step)];
  };

  return (
    <FlowNamesContext value={names}>
      <Box sx={{ height: '100%', minHeight: 440, border: 1, borderColor: 'divider', borderRadius: 1.5, overflow: 'hidden', bgcolor: 'background.paper' }}>
        <ReactFlow<FlowNode, Edge>
          aria-label={t('agentEdit.map')}
          nodes={steps.nodes}
          edges={steps.edges}
          nodeTypes={nodeTypes}
          edgeTypes={edgeTypes}
          defaultEdgeOptions={{ type: 'custom', markerEnd: { type: MarkerType.ArrowClosed, width: 20, height: 20 } }}
          connectionLineType={ConnectionLineType.SmoothStep}
          connectionMode={ConnectionMode.Loose}
          connectionRadius={isSmall ? 44 : 30}
          connectOnClick={false}
          isValidConnection={connection => isConnectionAllowed({
            source: connection.source, target: connection.target, sourceHandle: connection.sourceHandle ?? null, targetHandle: connection.targetHandle ?? null,
          }, agent.nodes, agent.edges)}
          onNodesChange={steps.onNodesChange}
          onEdgesChange={steps.onEdgesChange}
          onConnect={connection => {
            const startsAtTop = store.connectionStore.getState().connection.fromHandle?.type === 'target';
            change(current => connectSteps(current, connection, startsAtTop));
          }}
          onConnectEnd={onConnectEnd}
          onDelete={({ nodes, edges }) => remove(nodes.map(({ id }) => id), edges.map(({ id }) => id))}
          deleteKeyCode={['Backspace', 'Delete']}
          onNodeClick={(_event, node) => open(node.id)}
          onEdgeClick={(_event, edge) => open(edge.id)}
          onPaneClick={() => open(undefined)}
          onNodeContextMenu={(event, node) => openMenu(event, { kind: 'step', id: node.id })}
          onEdgeContextMenu={(event, edge) => openMenu(event, { kind: 'way', id: edge.id })}
          onPaneContextMenu={event => openMenu(event, { kind: 'map' })}
          onSelectionContextMenu={event => openMenu(event, { kind: 'several' })}
          onKeyDown={event => {
            if (!(event.ctrlKey || event.metaKey) || event.altKey) return;
            const key = event.key.toLowerCase();
            if ((key === 'c' || key === 'x') && copySteps(agent, steps.chosenSteps)) {
              event.preventDefault();
              if (key === 'x') remove(steps.chosenSteps, steps.chosenWays);
            }
            if (key === 'v') {
              event.preventDefault();
              paste();
            }
          }}
          fitView
          fitViewOptions={{ maxZoom: 1, padding: 0.2 }}
          minZoom={0.1}
          maxZoom={2}
          snapToGrid
          snapGrid={[15, 15]}
          attributionPosition="bottom-right"
        >
          <CanvasControls showMiniMap={!isSmall} />
          <Panel position="top-left">
            <Box sx={{ display: 'flex', flexWrap: 'wrap', bgcolor: 'background.paper', borderRadius: 1 }}>
              <AddStep place={shown && agent.nodes.some(({ id, data }) => id === shown && !['mcp', 'resource', 'finish', 'trigger'].includes(data.type)) ? { after: shown } : undefined} />
              <QuietButton onClick={() => {
                change(current => ({ ...current, nodes: computeAutoLayout(current.nodes, current.edges) }));
                onNextFrame(() => void fitView({ maxZoom: 1, padding: 0.2 }));
              }}>{t('agentEdit.tidyUp')}</QuietButton>
            </Box>
          </Panel>
        </ReactFlow>
      </Box>
      <MapMenu at={menu?.at} label={t(menu?.kind === 'follow' ? 'agentEdit.addStep' : 'agentEdit.actions')} items={itemsOf(menu)} onClose={() => setMenu(undefined)} />
    </FlowNamesContext>
  );
}
