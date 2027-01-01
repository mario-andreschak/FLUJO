'use client';

import { useCallback, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent } from 'react';
import { Box, useMediaQuery, useTheme } from '@mui/material';
import {
  ConnectionLineType, ConnectionMode, Panel, ReactFlow, ReactFlowProvider, useReactFlow, useReactFlowStoreApi,
  type Edge, type OnConnectEnd,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { useIsLookOnly } from '@/frontend/access/LookOnly';
import { QuietButton, type MoreMenuItem } from '@/frontend/components/ui';
import { CanvasControls } from '@/frontend/components/Flow/FlowManager/FlowBuilder/Canvas/components/CanvasControls';
import { MapEditingContext, type MapEditing, type Side } from '@/frontend/components/Flow/FlowManager/FlowBuilder/Canvas/mapEditing';
import ReadableView, { Overview, useReadableView } from '@/frontend/components/Flow/FlowManager/FlowBuilder/Canvas/components/ReadableView';
import { edgeTypes, nodeTypes } from '@/frontend/components/Flow/FlowManager/FlowBuilder/Canvas/stepTypes';
import { isConnectionAllowed } from '@/frontend/components/Flow/FlowManager/FlowBuilder/Canvas/utils/edgeUtils';
import { computeAutoLayout } from '@/frontend/components/Flow/FlowManager/FlowBuilder/Canvas/utils/autoLayout';
import { directConfigurationTargetFor, shouldOpenNodePicker } from '@/frontend/components/Flow/FlowManager/FlowBuilder/Canvas/utils/nodePickerGate';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useAnimationFrame } from '@/frontend/hooks/timing';
import { useLatest } from '@/frontend/hooks/useLatest';
import { isShortcut } from '@/frontend/utils/keyboard';
import type { FlowNode, NodeType } from '@/shared/types/flow';
import { validTargetTypesFor } from '@/utils/shared/connectionRules';
import { HUMAN_ROUTES } from '@/utils/shared/humanStep';
import { goesBothWays } from '@/utils/shared/stepWays';
import AddStep from '../steps/AddStep';
import { useAgentEditor } from '../steps/editor';
import { useStepWindow } from '../steps/openWindow';
import { stepText } from '../steps/stepSummary';
import { useStepActions } from '../steps/useStepActions';
import { setAfterAnswer } from '../steps/wayEdits';
import { answersInWords } from '../steps/wayWords';
import { copySteps, hasCopiedSteps, pasteSteps } from './mapClipboard';
import { addConnected, canGoBothWays, connectSteps, hasItsOnlyWay, lineOfPerson, placeBeside, removeFromMap, setBothWays, type LineOfPerson, type Origin } from './mapEdits';
import MapMenu, { KindLabel, type FollowingKind, type MapPoint } from './MapMenu';
import { useMapSteps } from './useMapSteps';

/** An automation is added on its own page, and an agent starts in one place. */
const canFollow = (type: NodeType): type is FollowingKind => type !== 'trigger' && type !== 'start';

const SURFACES = {
  '--xy-background-color': 'transparent',
  '--xy-attribution-background-color': 'transparent',
  '--xy-minimap-background-color': 'var(--raised)',
  '--xy-controls-button-background-color': 'var(--raised)',
  '--xy-controls-button-background-color-hover': 'var(--hover)',
  '--xy-controls-button-border-color': 'var(--line)',
  '--xy-controls-box-shadow': 'none',
};

/** Beside the buttons at the top and the ones at the bottom. */
const BETWEEN_THE_BUTTONS = { top: 60, side: 20, bottom: 32 };

type OpenMenu = { at: MapPoint } & (
  | { kind: 'follow'; origin: Origin; position: MapPoint }
  | { kind: 'step' | 'way'; id: string }
  | { kind: 'answer'; line: LineOfPerson }
  | { kind: 'map' }
  | { kind: 'several' }
);

/** The steps on a map, for agents whose ways cross and for people who like to draw. The panel beside it is the same as beside the list. */
export default function MapView({ shown }: { shown?: string }) {
  return <ReactFlowProvider><TheMap shown={shown} /></ReactFlowProvider>;
}

function TheMap({ shown }: { shown?: string }) {
  const { t, formatList } = useI18n();
  const theme = useTheme();
  const isLookOnly = useIsLookOnly();
  const isSmall = useMediaQuery(theme.breakpoints.down('sm'), { noSsr: true });
  const { agent, change, changeWithUndo, open, models, apps, agents, justAdded, atWork } = useAgentEditor();
  const actionsFor = useStepActions();
  const textOf = useCallback((id: string) => {
    const step = agent.nodes.find(node => node.id === id);
    return step && stepText(step, { agent, models, apps, agents, justAdded }, { t, formatList });
  }, [agent, models, apps, agents, justAdded, t, formatList]);
  const nameOf = useCallback((item: FlowNode | Edge) => {
    const name = (id: string) => textOf(id)?.name ?? '';
    return 'source' in item ? t('agentEdit.way.title', { from: name(item.source), to: name(item.target) }) : name(item.id);
  }, [textOf, t]);
  const steps = useMapSteps({ agent, nameOf, change, shown });
  const { screenToFlowPosition } = useReactFlow();
  const start = agent.nodes.find(({ data }) => data.type === 'start');
  const wanted = atWork?.step ?? agent.edges.find(({ id }) => id === shown)?.source ?? shown;
  const [focus, setFocus] = useState(wanted ?? start?.id);
  if (wanted && wanted !== focus) setFocus(wanted);
  const showWell = useReadableView(focus, BETWEEN_THE_BUTTONS);
  const store = useReactFlowStoreApi<FlowNode, Edge>();
  const onNextFrame = useAnimationFrame();
  const [menu, setMenu] = useState<OpenMenu>();
  const unclear = useRef<LineOfPerson>(undefined);
  const openWindow = useStepWindow();
  /** The first click opens the settings beside the map, which can come to stand under the pointer. So the second one of a double click belongs to what the first one was on, wherever it lands. */
  const openOn = (id: string | undefined) => {
    open(id);
    if (!id || !openWindow) return;
    document.addEventListener('click', second => {
      if (second.detail !== 2) return;
      second.preventDefault();
      second.stopPropagation();
      window.getSelection()?.removeAllRanges();
      openWindow(id);
    }, { capture: true, once: true });
  };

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
  const remove = (nodeIds: readonly string[], edgeIds: readonly string[]) => {
    const gone = nodeIds.length ? agent.nodes.filter(({ id }) => nodeIds.includes(id)) : agent.edges.filter(({ id }) => edgeIds.includes(id));
    changeWithUndo(current => removeFromMap(current, nodeIds, edgeIds), formatList(gone.map(nameOf)));
  };
  const paste = () => {
    const { agent: next, ids } = pasteSteps(agent);
    if (!ids.length) return;
    change(() => next);
    steps.select(ids);
  };

  const doing = useLatest({
    addFrom: (origin: Origin, side: Side, at: MapPoint) => {
      const node = agent.nodes.find(({ id }) => id === origin.nodeId);
      if (node) askWhatFollows(origin, placeBeside(node, side), at);
    },
    bend: (edgeId: string, waypoints: MapPoint[] | null) => change(current => ({ ...current, edges: current.edges.map(edge => {
      if (edge.id !== edgeId) return edge;
      const { waypoint: _old, ...data } = edge.data ?? {};
      return { ...edge, data: { ...data, waypoints: waypoints ?? undefined } };
    }) }), `bend:${edgeId}`),
  });
  const spoken = useMemo(() => ({
    'node.a11yDescription.default': t('agentEdit.map.step.help'),
    'node.a11yDescription.keyboardDisabled': t('agentEdit.map.step.help'),
    'node.a11yDescription.ariaLiveMessage': () => t('agentEdit.map.step.moved'),
    'edge.a11yDescription.default': t('agentEdit.map.way.help'),
    'controls.ariaLabel': t('agentEdit.map.view'),
    'controls.zoomIn.ariaLabel': t('agentEdit.map.larger'),
    'controls.zoomOut.ariaLabel': t('agentEdit.map.smaller'),
    'controls.fitView.ariaLabel': t('agentEdit.map.all'),
    'minimap.ariaLabel': t('agentEdit.map.overview'),
    'handle.ariaLabel': t('agentEdit.map.handle'),
  }), [t]);
  const onMap = useMemo((): MapEditing => ({
    textOf,
    atWork,
    canAddFrom: id => !isLookOnly && !hasItsOnlyWay(agent, id),
    addFrom: (...asked) => doing.current.addFrom(...asked),
    bend: isLookOnly ? undefined : (...asked) => doing.current.bend(...asked),
  }), [agent, textOf, atWork, doing, isLookOnly]);

  const onConnectEnd: OnConnectEnd = (event, { fromNode, fromHandle, toHandle }) => {
    const { clientX: x, clientY: y } = 'changedTouches' in event ? event.changedTouches[0] : event;
    if (unclear.current) {
      setMenu({ kind: 'answer', line: unclear.current, at: { x, y } });
      unclear.current = undefined;
      return;
    }
    if (!fromNode || !fromHandle?.id || !shouldOpenNodePicker({
      fromNodeType: fromNode.type, fromHandleType: fromHandle.type, fromHandleId: fromHandle.id, landedOnHandle: Boolean(toHandle),
      droppedOnPane: Boolean((event.target as Element | null)?.closest('.react-flow__pane')), subflowHasOutgoing: hasItsOnlyWay(agent, fromNode.id),
    })) return;
    askWhatFollows({ nodeId: fromNode.id, handleId: fromHandle.id }, screenToFlowPosition({ x, y }), { x, y });
  };

  const onKeyDown = (event: KeyboardEvent) => {
    const focused = event.target as Element;
    if ((event.key === 'Enter' || event.key === ' ') && focused.matches('.react-flow__node, .react-flow__edge')) open(focused.getAttribute('data-id') ?? undefined);
    const cuts = isShortcut(event.nativeEvent, 'x');
    if ((cuts || isShortcut(event.nativeEvent, 'c')) && copySteps(agent, steps.chosenSteps)) {
      event.preventDefault();
      if (cuts) remove(steps.chosenSteps, steps.chosenWays);
    }
    if (isShortcut(event.nativeEvent, 'v')) {
      event.preventDefault();
      paste();
    }
  };

  const openMenu = (event: { preventDefault: () => void; clientX: number; clientY: number }, what: { kind: 'step' | 'way'; id: string } | { kind: 'map' } | { kind: 'several' }) => {
    event.preventDefault();
    setMenu({ ...what, at: { x: event.clientX, y: event.clientY } });
  };
  const itemsOf = (current: OpenMenu | undefined): MoreMenuItem[] => {
    const windowItem = (id: string) => openWindow ? [{ key: 'window', label: t('agentStep.allSettings'), onSelect: () => openWindow(id) }] : [];
    const pasteItem = hasCopiedSteps() ? [{ key: 'paste', label: t('agentEdit.paste'), onSelect: paste }] : [];
    if (!current) return [];
    if (current.kind === 'follow') {
      const type = agent.nodes.find(({ id }) => id === current.origin.nodeId)?.data.type as NodeType | undefined;
      return validTargetTypesFor(type, current.origin.handleId).filter(canFollow)
        .map(kind => ({ key: kind, label: <KindLabel type={kind} />, onSelect: () => follow(kind, current.origin, current.position) }));
    }
    if (current.kind === 'map') return pasteItem;
    if (current.kind === 'answer') return HUMAN_ROUTES.map(answer => ({
      key: answer, label: answersInWords([answer], t), onSelect: () => change(now => setAfterAnswer(now, current.line.person, answer, { step: current.line.to })),
    }));
    if (current.kind === 'several') return [
      { key: 'copy', label: t('agentEdit.copy'), onSelect: () => { copySteps(agent, steps.chosenSteps); } },
      { key: 'remove', label: t('agentEdit.remove'), onSelect: () => remove(steps.chosenSteps, steps.chosenWays) },
    ];
    if (current.kind === 'way') {
      const edge = agent.edges.find(({ id }) => id === current.id);
      const isBoth = edge !== undefined && goesBothWays(edge);
      const person = agent.nodes.find(({ id, data }) => id === edge?.target && data.type === 'human');
      return edge ? [
        ...windowItem(edge.id),
        ...(person && !isBoth ? [{ key: 'no', label: t('agentBuild.map.backAfterNo'), onSelect: () => change(now => setAfterAnswer(now, person.id, 'rejected', { step: edge.source })) }] : []),
        ...(canGoBothWays(agent, edge) ? [{ key: 'both', label: t(isBoth ? 'agentEdit.way.oneWay' : 'agentEdit.way.bothWays'), onSelect: () => change(now => setBothWays(now, edge.id, !isBoth)) }] : []),
        { key: 'remove', label: t('agentEdit.remove'), onSelect: () => remove([], [edge.id]) },
      ] : [];
    }
    const step = agent.nodes.find(({ id }) => id === current.id);
    if (!step || step.data.type === 'start') return pasteItem;
    return [...windowItem(step.id), { key: 'copy-step', label: t('agentEdit.copy'), onSelect: () => { copySteps(agent, [step.id]); } }, ...pasteItem, ...actionsFor(step)];
  };

  return (
    <MapEditingContext value={onMap}>
      <Box sx={{ height: '100%', minHeight: 440, border: 1, borderColor: 'divider', borderRadius: 1.5, overflow: 'hidden', bgcolor: 'background.default', '& .react-flow': SURFACES }}>
        <ReactFlow<FlowNode, Edge>
          aria-label={t('agentEdit.map')}
          ariaLabelConfig={spoken}
          defaultMarkerColor={theme.palette.text.secondary}
          forceColorMode={theme.palette.mode}
          nodes={steps.nodes}
          edges={steps.edges}
          nodeTypes={nodeTypes}
          edgeTypes={edgeTypes}
          defaultEdgeOptions={{ type: 'custom' }}
          connectionLineType={ConnectionLineType.SmoothStep}
          connectionMode={ConnectionMode.Loose}
          connectionRadius={isSmall ? 44 : 30}
          connectOnClick={false}
          nodesDraggable={!isLookOnly}
          nodesConnectable={!isLookOnly}
          isValidConnection={connection => isConnectionAllowed({
            source: connection.source, target: connection.target, sourceHandle: connection.sourceHandle ?? null, targetHandle: connection.targetHandle ?? null,
          }, agent.nodes, agent.edges)}
          onNodesChange={steps.onNodesChange}
          onEdgesChange={steps.onEdgesChange}
          onConnect={connection => {
            const startsAtTop = store.connectionStore.getState().connection.fromHandle?.type === 'target';
            const line = lineOfPerson(agent, connection, startsAtTop);
            if (line && !line.answer) unclear.current = line;
            else change(current => connectSteps(current, connection, startsAtTop));
          }}
          onConnectEnd={onConnectEnd}
          onDelete={({ nodes, edges }) => remove(nodes.map(({ id }) => id), edges.map(({ id }) => id))}
          deleteKeyCode={isLookOnly ? null : ['Backspace', 'Delete']}
          onNodeClick={(_event, node) => openOn(node.id)}
          onEdgeClick={(_event, edge) => openOn(edge.id)}
          onPaneClick={() => openOn(undefined)}
          zoomOnDoubleClick={false}
          onNodeContextMenu={(event, node) => openMenu(event, { kind: 'step', id: node.id })}
          onEdgeContextMenu={(event, edge) => openMenu(event, { kind: 'way', id: edge.id })}
          onPaneContextMenu={event => openMenu(event, { kind: 'map' })}
          onSelectionContextMenu={event => openMenu(event, { kind: 'several' })}
          onKeyDown={onKeyDown}
          zIndexMode="manual"
          minZoom={0.1}
          maxZoom={2}
          snapToGrid
          snapGrid={[15, 15]}
          attributionPosition="bottom-right"
          proOptions={{ hideAttribution: true }}
        >
          <CanvasControls showMiniMap={false} />
          <Overview />
          <ReadableView focus={focus} room={BETWEEN_THE_BUTTONS} />
          <Panel position="top-left">
            <Box sx={{ display: 'flex', flexWrap: 'wrap', bgcolor: 'background.paper', borderRadius: 1 }}>
              <AddStep place={shown && agent.nodes.some(({ id, data }) => id === shown && !['mcp', 'resource', 'finish', 'trigger'].includes(data.type)) ? { after: shown } : undefined} />
              <QuietButton changes onClick={() => {
                change(current => ({ ...current, nodes: computeAutoLayout(current.nodes, current.edges) }));
                onNextFrame(showWell);
              }}>{t('agentEdit.tidyUp')}</QuietButton>
            </Box>
          </Panel>
        </ReactFlow>
      </Box>
      <MapMenu at={menu?.at} label={t(menu?.kind === 'follow' ? 'agentEdit.addStep' : menu?.kind === 'answer' ? 'agentBuild.map.whichAnswer' : 'agentEdit.actions')} isQuestion={menu?.kind === 'answer'} items={itemsOf(menu)} onClose={() => setMenu(undefined)} />
    </MapEditingContext>
  );
}
