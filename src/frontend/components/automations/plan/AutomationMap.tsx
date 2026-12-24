'use client';

import { useCallback, useMemo, useRef, type ReactNode } from 'react';
import { Background, BackgroundVariant, Controls, ReactFlow, ReactFlowProvider, type ReactFlowInstance } from '@xyflow/react';
import { Box, MenuItem, Stack, TextField, Typography, useMediaQuery } from '@mui/material';
import { useTheme } from '@mui/material/styles';
import { edgeTypes as agentEdgeTypes, nodeTypes as agentNodeTypes } from '@/frontend/components/Flow/FlowManager/FlowBuilder/Canvas/Canvas';
import { FlowNamesContext } from '@/frontend/components/Flow/FlowManager/FlowBuilder/CustomNodes/flowNamesContext';
import { QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useDebouncedCallback } from '@/frontend/hooks/timing';
import { useWorkspaceUiPreference } from '@/frontend/hooks/useUiPreference';
import type { AutomationMapResponse } from '@/shared/types/waves/automationMap';
import { buildSimpleMap, buildStepsMap, type IsShown, type MapMode } from './mapGraph';
import { MapActions, MapAgentFrameNode, MapAgentNode, MapPackageNode, MapRelationAnchorNode, MapTriggerNode, type MapActionsValue } from './MapNodes';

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
  const chainId = followedId ? map.executions.find(({ executionId }) => executionId === followedId)?.waveIds[0] ?? null : null;
  const graph = useMemo(() => (mode === 'simple' ? buildSimpleMap : buildStepsMap)(map, chainId, isShown, {
    workspaceLabel: t('automations.plan.own'),
    workspaceDescription: '',
    sharedContentLabel: t('automations.map.shared'),
    flowCount: count => tp('automations.map.agents', count),
    relationThen: t('automations.map.then'),
    relationOnError: t('automations.map.onError'),
    relationCompletedOrError: t('automations.map.always'),
    relationSubflow: t('automations.map.helper'),
    relationParallelSubflow: t('automations.map.helpers'),
  }), [mode, map, chainId, isShown, t, tp]);
  const flowNames = useMemo(() => new Map(map.flows.map(({ flow }) => [flow.id, flow.name])), [map.flows]);
  const actions = useMemo<MapActionsValue>(() => ({
    followedId,
    whenOf,
    follow: id => onFollow(id === followedId ? null : id),
  }), [followedId, onFollow, whenOf]);
  const isLarge = map.flows.length > READABLE_AT_ONCE;

  // Shows the whole map once its first parts have their size.
  const fit = useDebouncedCallback(() => {
    const duration = isStill ? 0 : 150;
    if (isLarge) void drawing.current?.setViewport({ x: 24, y: 24, zoom: 0.7 }, { duration });
    else void drawing.current?.fitView({ padding: 0.1, maxZoom: 1, duration });
  }, 30);

  return (
    <FlowNamesContext.Provider value={flowNames}>
      <MapActions.Provider value={actions}>
        <ReactFlow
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
    </FlowNamesContext.Provider>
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
        <TextField
          select
          size="small"
          value={MODES.includes(mode) ? mode : 'simple'}
          onChange={({ target }) => setMode(target.value as MapMode)}
          slotProps={{ htmlInput: { 'aria-label': t('automations.map.detail') } }}
        >
          {MODES.map(item => <MenuItem key={item} value={item}>{t(`automations.map.mode.${item}`)}</MenuItem>)}
        </TextField>
        {filter}
      </Stack>
      <Box
        data-testid="automation-map"
        sx={{
          '--map-ground': ground,
          height: 'max(420px, calc(100dvh - var(--app-bar-height) - var(--active-subnav-height) - 260px))',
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
