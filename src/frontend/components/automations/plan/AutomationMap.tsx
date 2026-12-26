'use client';

import { useCallback, useEffect, useMemo, useRef, type ReactNode } from 'react';
import { Background, BackgroundVariant, Controls, getViewportForBounds, ReactFlow, ReactFlowProvider, type Rect, type ReactFlowInstance } from '@xyflow/react';
import { Box, MenuItem, Stack, TextField, Typography, useMediaQuery } from '@mui/material';
import { useTheme } from '@mui/material/styles';
import { edgeTypes as agentEdgeTypes, nodeTypes as agentNodeTypes } from '@/frontend/components/Flow/FlowManager/FlowBuilder/Canvas/stepTypes';
import { NamesContext, useNames } from '@/frontend/components/Flow/FlowManager/FlowBuilder/CustomNodes/names';
import { QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useDebouncedCallback } from '@/frontend/hooks/timing';
import { useWorkspaceUiPreference } from '@/frontend/hooks/useUiPreference';
import type { AutomationMapResponse } from '@/shared/types/waves/automationMap';
import { followedFrom } from './followed';
import { buildSimpleMap, buildStepsMap, type IsShown, type MapGraph, type MapMode } from './mapGraph';
import { MapActions, MapAgentFrameNode, MapAgentNode, MapPackageNode, MapRelationAnchorNode, MapTriggerNode, type MapActionsValue } from './MapNodes';
import { ForOneself } from '@/frontend/access/LookOnly';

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
/** A map of more agents than this starts at its first ones: all together would be too small to read. */
const READABLE_AT_ONCE = 24;
const SMALLEST_READABLE = 0.6;

function boundsOf({ nodes }: MapGraph, ids: readonly string[]): Rect {
  const parts = nodes.filter(({ id }) => ids.includes(id)).map(({ position, style }) => ({ ...position, width: Number(style?.width), height: Number(style?.height) }));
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
  whenOf: (id: string) => string | undefined;
}

function Drawing({ map, isShown, mode, followedId, onFollow, whenOf }: Omit<AutomationMapProps, 'filter' | 'openId'> & { mode: MapMode; followedId?: string }) {
  const theme = useTheme();
  const { t, tp } = useI18n();
  const isStill = useMediaQuery('(prefers-reduced-motion: reduce)');
  const drawing = useRef<ReactFlowInstance>(undefined);
  const frame = useRef<HTMLDivElement>(null);
  const followed = useMemo(() => followedId ? followedFrom(map, followedId) : undefined, [map, followedId]);
  const agentNames = useMemo(() => new Map(map.flows.map(({ flow }) => [flow.id, flow.name])), [map.flows]);
  const names = useNames(agentNames);
  const graph = useMemo(() => (mode === 'simple' ? buildSimpleMap : buildStepsMap)(map, followed, isShown, {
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
  const actions = useMemo<MapActionsValue>(() => ({
    followedId,
    whenOf,
    follow: id => onFollow(id === followedId ? null : id),
  }), [followedId, onFollow, whenOf]);
  const isLarge = map.flows.length > READABLE_AT_ONCE;

  /** All that follows, or only the agent at its beginning when all would be too small to read. */
  const viewOf = (ids: readonly string[]) => {
    const { clientWidth, clientHeight } = frame.current!;
    const [all, first] = [ids, ids.slice(0, 1)].map(shown => getViewportForBounds(boundsOf(graph, shown), clientWidth, clientHeight, 0, 1, 0.1));
    return all.zoom < SMALLEST_READABLE ? first : all;
  };

  // Shows the whole map once its first parts have their size.
  const fit = useDebouncedCallback(() => {
    const duration = isStill ? 0 : 150;
    const ids = [...followed?.flows ?? []].map(id => graph.flowNodeIds.get(id)).filter(id => id !== undefined);
    if (isLarge) void drawing.current?.setViewport(ids.length ? viewOf(ids) : { x: 24, y: 24, zoom: 1 }, { duration });
    else void drawing.current?.fitView({ padding: 0.1, maxZoom: 1, duration });
  }, 30);

  useEffect(() => { if (isLarge && followedId) fit(); }, [isLarge, followedId, fit]);

  return (
    <NamesContext value={names}>
      <MapActions.Provider value={actions}>
        <ReactFlow
          ref={frame}
          key={mode}
          nodes={graph.nodes}
          edges={graph.edges}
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
        >
          <Background variant={BackgroundVariant.Dots} gap={22} size={1} color={theme.palette.divider} />
          <Controls showInteractive={false} position="bottom-left" />
        </ReactFlow>
      </MapActions.Provider>
    </NamesContext>
  );
}

/** Every agent, what starts it, and what it starts. */
export default function AutomationMap({ filter, openId, ...drawing }: AutomationMapProps) {
  const { t } = useI18n();
  const { map, onFollow } = drawing;
  const [mode, setMode] = useWorkspaceUiPreference<MapMode>('flujo-ui:automations:map', 'simple');
  const followed = map.executions.find(({ executionId }) => executionId === openId);
  const ground = useTheme().palette.background.default;
  const letGo = useCallback(() => onFollow(null), [onFollow]);
  if (map.flows.length === 0) return <Typography color="textSecondary" sx={{ py: 3 }}>{t('automations.map.empty')}</Typography>;
  return (
    <Stack spacing={1.5}>
      <Stack direction="row" useFlexGap spacing={1} sx={{ flexWrap: 'wrap', alignItems: 'center' }}>
        <Typography role="status" variant="body2" color="textSecondary" sx={{ flex: '1 1 220px', overflowWrap: 'anywhere' }}>
          {followed ? t('automations.map.following', { name: followed.name }) : t('automations.map.help')}
          {followed && <QuietButton size="small" onClick={letGo}>{t('automations.map.showAll')}</QuietButton>}
        </Typography>
        <ForOneself>
          <TextField
            select
            size="small"
            value={MODES.includes(mode) ? mode : 'simple'}
            onChange={({ target }) => setMode(target.value as MapMode)}
            slotProps={{ htmlInput: { 'aria-label': t('automations.map.detail') } }}
          >
            {MODES.map(item => <MenuItem key={item} value={item}>{t(`automations.map.mode.${item}`)}</MenuItem>)}
          </TextField>
        </ForOneself>
        {filter}
      </Stack>
      <Box
        data-testid="automation-map"
        sx={{
          '--map-ground': ground,
          height: 'max(420px, calc(var(--page-height) - 260px))',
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
