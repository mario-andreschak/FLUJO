'use client';

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Background, BackgroundVariant, getViewportForBounds, ReactFlow, ReactFlowProvider, type Node, type NodeChangeset, type Rect, type ReactFlowInstance } from '@xyflow/react';
import { Box, MenuItem, Stack, Typography, useMediaQuery } from '@mui/material';
import { useTheme } from '@mui/material/styles';
import { edgeTypes as agentEdgeTypes, nodeTypes as agentNodeTypes } from '@/frontend/components/Flow/FlowManager/FlowBuilder/Canvas/stepTypes';
import { NamesContext, useNames } from '@/frontend/components/Flow/FlowManager/FlowBuilder/CustomNodes/names';
import { EmptyState, Field, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useDebouncedCallback } from '@/frontend/hooks/timing';
import { useWorkspaceUiPreference } from '@/frontend/hooks/useUiPreference';
import type { AutomationMapResponse } from '@/shared/types/waves/automationMap';
import { followedFrom } from './followed';
import { buildSimpleMap, buildStepsMap, withHeights, type IsShown, type MapGraph, type MapMode } from './mapGraph';
import { MapActions, MapAgentFrameNode, MapAgentNode, MapPackageNode, MapRelationAnchorNode, MapTriggerNode, type MapActionsValue } from './MapNodes';
import MapControls, { useMapWords } from '@/frontend/components/shared/MapControls';
import { ForOneself } from '@/frontend/access/LookOnly';
import { startEachOther, whatStarts } from './whatStarts';

const NODE_TYPES = {
  ...agentNodeTypes,
  mapPackage: MapPackageNode,
  mapAgentFrame: MapAgentFrameNode,
  mapAgent: MapAgentNode,
  mapTrigger: MapTriggerNode,
  mapRelationAnchor: MapRelationAnchorNode,
};
// Agents saved long ago name the same line `flowEdge`.
const EDGE_TYPES = { ...agentEdgeTypes, flowEdge: agentEdgeTypes.custom };

const MODES: readonly MapMode[] = ['simple', 'steps'];
/** Of a map with more agents than this only the part in view is drawn. */
const DRAWN_AT_ONCE = 24;
const SMALLEST_READABLE = 0.6;
/** The free space before the first agent. */
const EDGE = 24;

function boundsOf({ nodes }: MapGraph, ids: readonly string[]): Rect {
  const parts = nodes.filter(({ id }) => ids.includes(id)).map(({ position, style, initialHeight }) => ({ ...position, width: Number(style?.width), height: Number(style?.height ?? initialHeight) }));
  const x = Math.min(...parts.map(part => part.x));
  const y = Math.min(...parts.map(part => part.y));
  return { x, y, width: Math.max(...parts.map(part => part.x + part.width)) - x, height: Math.max(...parts.map(part => part.y + part.height)) - y };
}

export interface AutomationMapProps {
  map: AutomationMapResponse;
  isShown: IsShown;
  filter: ReactNode;
  /** The automation whose chain is followed. */
  openId?: string;
  onFollow: (id: string | null) => void;
  onList: () => void;
  /** Of an agent, as the other pages call it. */
  nameOf: (agentId: string) => string | undefined;
  whenOf: (id: string) => string | undefined;
}

/** Every agent with what starts it, as large as it can be read. */
function Drawing({ map, isShown, mode, followedId, onFollow, whenOf }: Omit<AutomationMapProps, 'filter' | 'openId' | 'nameOf' | 'onList'> & { mode: MapMode; followedId?: string }) {
  const theme = useTheme();
  const { t, tp } = useI18n();
  const isStill = useMediaQuery('(prefers-reduced-motion: reduce)');
  const drawing = useRef<ReactFlowInstance>(undefined);
  const frame = useRef<HTMLDivElement>(null);
  const followed = useMemo(() => followedId ? followedFrom(map, followedId) : undefined, [map, followedId]);
  const agentNames = useMemo(() => new Map(map.flows.map(({ flow }) => [flow.id, flow.name])), [map.flows]);
  const names = useNames(agentNames);
  const planned = useMemo(() => (mode === 'simple' ? buildSimpleMap : buildStepsMap)(map, followed, isShown, {
    workspaceLabel: t('automations.plan.own'),
    workspaceDescription: '',
    sharedContentLabel: t('automations.map.shared'),
    flowCount: count => tp('automations.map.agents', count),
    relationThen: t('automations.map.then'),
    relationOnError: t('automations.map.onError'),
    relationCompletedOrError: t('automations.map.always'),
    relationSubflow: t('automations.map.helper'),
    relationParallelSubflow: t('automations.map.helpers'),
    appNames: names.apps,
  }), [mode, map, followed, isShown, t, tp, names]);
  const [heights, setHeights] = useState<ReadonlyMap<string, number>>(new Map());
  const graph = useMemo(() => withHeights(planned, heights), [planned, heights]);
  const keepHeights = useCallback((changes: NodeChangeset<Node>) => {
    const drawn = changes.applyTo(planned.nodes).flatMap(({ id, measured }) => measured?.height ? [[id, measured.height] as const] : []);
    setHeights(known => drawn.some(([id, height]) => known.get(id) !== height) ? new Map([...known, ...drawn]) : known);
  }, [planned]);
  const actions = useMemo<MapActionsValue>(() => ({
    followedId,
    whenOf,
    follow: id => onFollow(id === followedId ? null : id),
  }), [followedId, onFollow, whenOf]);
  const isLarge = map.flows.length > DRAWN_AT_ONCE;

  /** Everything, or only the beginning when everything would be too small to read. */
  const fit = useDebouncedCallback(() => {
    const { clientWidth, clientHeight } = frame.current!;
    const ids = [...followed?.flows ?? graph.flowNodeIds.keys()].map(id => graph.flowNodeIds.get(id)).filter(id => id !== undefined);
    if (!ids.length) return;
    const viewOf = (shown: Rect) => getViewportForBounds(shown, clientWidth, clientHeight, 0, 1, 0.1);
    const all = viewOf(boundsOf(graph, ids));
    const first = boundsOf(graph, ids.slice(0, 1));
    const zoom = viewOf(first).zoom;
    const beginning = { x: EDGE - first.x * zoom, y: EDGE - first.y * zoom, zoom };
    void drawing.current?.setViewport(all.zoom < SMALLEST_READABLE ? beginning : all, { duration: isStill ? 0 : 150 });
  }, 30);

  useEffect(() => { if (followedId) fit(); }, [followedId, fit]);

  return (
    <NamesContext value={names}>
      <MapActions.Provider value={actions}>
        <ReactFlow
          ref={frame}
          key={mode}
          nodes={graph.nodes}
          edges={graph.edges}
          onNodesChange={keepHeights}
          nodeTypes={NODE_TYPES}
          edgeTypes={EDGE_TYPES}
          onInit={instance => { drawing.current = instance; fit(); }}
          onPaneClick={() => { if (followedId) onFollow(null); }}
          onlyRenderVisibleElements={isLarge}
          minZoom={0.05}
          maxZoom={1.8}
          nodesDraggable={false}
          nodesConnectable={false}
          panOnScroll
          deleteKeyCode={null}
          proOptions={{ hideAttribution: true }}
          forceColorMode={theme.palette.mode}
          aria-label={t('automations.map.label')}
          ariaLabelConfig={useMapWords()}
        >
          <Background variant={BackgroundVariant.Dots} gap={22} size={1} color={theme.palette.divider} />
        </ReactFlow>
        <MapControls />
      </MapActions.Provider>
    </NamesContext>
  );
}

/** What starts by itself, and what follows from it. */
export default function AutomationMap({ filter, openId, map: all, nameOf, onList, ...props }: AutomationMapProps) {
  const { t } = useI18n();
  const { onFollow } = props;
  const map = useMemo(() => whatStarts(all, nameOf), [all, nameOf]);
  const drawing = { ...props, map };
  const [mode, setMode] = useWorkspaceUiPreference<MapMode>('flujo-ui:automations:map', 'simple');
  const followed = map.executions.find(({ executionId }) => executionId === openId);
  const ground = useTheme().palette.background.default;
  const letGo = useCallback(() => onFollow(null), [onFollow]);
  if (!startEachOther(map)) return <EmptyState title={t('automations.map.empty')} action={<QuietButton onClick={onList}>{t('automations.map.toList')}</QuietButton>} />;
  return (
    <Stack spacing={1.5}>
      <Stack direction="row" useFlexGap spacing={1} sx={{ flexWrap: 'wrap', alignItems: 'center' }}>
        <Typography role="status" variant="body2" color="textSecondary" sx={{ flex: '1 1 220px', overflowWrap: 'anywhere' }}>
          {followed ? t('automations.map.following', { name: followed.name }) : t('automations.map.help')}
          {followed && <QuietButton size="small" onClick={letGo}>{t('automations.map.showAll')}</QuietButton>}
        </Typography>
        <ForOneself>
          <Field
            isLabelHidden
            label={t('automations.map.detail')}
            select
            size="small"
            value={MODES.includes(mode) ? mode : 'simple'}
            onChange={({ target }) => setMode(target.value as MapMode)}
          >
            {MODES.map(item => <MenuItem key={item} value={item}>{t(`automations.map.mode.${item}`)}</MenuItem>)}
          </Field>
        </ForOneself>
        {filter}
      </Stack>
      <Box
        data-testid="automation-map"
        sx={{
          '--map-ground': ground,
          height: 'max(420px, calc(var(--page-height) - 260px))',
          display: 'flex',
          flexDirection: 'column',
          border: 1,
          borderColor: 'divider',
          borderRadius: 1.25,
          overflow: 'hidden',
          color: 'text.secondary',
          '--xy-background-color': 'transparent',
        }}
      >
        <ReactFlowProvider><Drawing {...drawing} mode={mode === 'steps' ? 'steps' : 'simple'} followedId={followed?.executionId} /></ReactFlowProvider>
      </Box>
    </Stack>
  );
}
