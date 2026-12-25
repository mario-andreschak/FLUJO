'use client';

import { useEffect, useMemo, useState } from 'react';
import { Box } from '@mui/material';
import { useTheme } from '@mui/material/styles';
import { visuallyHidden } from '@mui/utils';
import { Controls, MiniMap, ReactFlow, ReactFlowProvider, useReactFlow, useViewportStore, type NodeTypes } from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { FleetMachineView, FleetSwarmSummary } from '@/shared/types/fleet';
import { layoutFleet, type FleetLayout } from '../layout';
import { machineName, type Shown } from '../page/machineWords';
import { keyOf, openedOf, type Everything } from '../page/machineOrder';
import { teamState } from '../page/teamWords';
import type { Opened } from '../page/useMachinesAddress';
import type { FleetEventListener } from '../useFleetOverview';
import Links from './Links';
import type { PlaceNode } from './names';
import NamesOnMap from './NamesOnMap';
import { entryOf, type MapNode } from './nodes';
import { MachinePlace, TeamPlace } from './Place';

const NODE_TYPES: NodeTypes = { links: Links, machine: MachinePlace, team: TeamPlace };
const MOVE_MS = 150;
/** With room for the names, which keep their size however far away the map is. */
const ALL = { padding: { top: '56px', right: '56px', bottom: '64px', left: '56px' }, maxZoom: 1.3 } as const;
const EDGE = 48;

/** Keeps everything in view until somebody moves the map, and after that what is open or has the keyboard. */
function InView({ layout, openId, hasMoved }: { layout: FleetLayout; openId?: string; hasMoved: boolean }) {
  const { fitView, getViewport, setCenter } = useReactFlow();
  const width = useViewportStore((state) => state.width);
  const height = useViewportStore((state) => state.height);
  useEffect(() => {
    if (!width || !height) return;
    if (!hasMoved) {
      void fitView(ALL);
      return;
    }
    const place = openId === undefined ? undefined : layout.byId.get(openId);
    if (!place) return;
    const { x, y, zoom } = getViewport();
    const [left, top] = [place.x * zoom + x, place.y * zoom + y];
    if (left < EDGE || top < EDGE || left > width - EDGE || top > height - EDGE) void setCenter(place.x, place.y, { zoom, duration: MOVE_MS });
  }, [fitView, getViewport, setCenter, width, height, layout, openId, hasMoved]);
  return null;
}

export interface MachinesMapProps extends Pick<Everything, 'thisMachine' | 'machines' | 'teams'> {
  openKey?: string;
  hrefOf: (opened: Opened) => string;
  onOpen: (opened: Opened) => void;
  stateOf: (machine: FleetMachineView) => Shown;
  subscribe: (listener: FleetEventListener) => () => void;
}

function MapOfMachines({ thisMachine, machines, teams, openKey, hrefOf, onOpen, stateOf, subscribe }: MachinesMapProps) {
  const words = useI18n();
  const { t } = words;
  const { palette } = useTheme();
  const { setCenter, getZoom } = useReactFlow();
  const [hasMoved, setHasMoved] = useState(false);
  const layout = useMemo(() => {
    const isOnMap = (team: FleetSwarmSummary) => !teamState(team, words).isOver || keyOf(openedOf({ kind: 'team', team }, thisMachine.machineId)) === openKey;
    return layoutFleet(thisMachine, [...machines], teams.filter(isOnMap));
  }, [thisMachine, machines, teams, openKey, words]);
  const places = layout.nodes.filter((node) => node.kind !== 'agent').map((place) => ({ place, opened: openedOf(entryOf(place), thisMachine.machineId) }));
  const members = layout.nodes.filter((node) => node.kind === 'agent');
  const openId = places.find(({ opened }) => keyOf(opened) === openKey)?.place.id;
  const placeNodes = places.map(({ place, opened }): PlaceNode => {
    const base = { id: place.id, position: { x: place.x, y: place.y }, width: place.r * 2, height: place.r * 2 };
    const shared = { href: hrefOf(opened), isOpen: place.id === openId, onOpen: () => onOpen(opened) };
    return place.kind === 'machine'
      ? {
          ...base, type: 'machine',
          data: { ...shared, place, isThis: place.machine.isThis, name: machineName(place.machine, words), shown: stateOf(place.machine), nameRoom: place.nameRoom },
        }
      : {
          ...base, type: 'team',
          data: {
            ...shared, place, name: place.swarm.title, shown: teamState(place.swarm, words), nameRoom: place.r * 2 + 40, isNameAbove: place.y < (layout.byId.get(place.machineId)?.y ?? 0),
            members: members.filter(({ swarmNodeId }) => swarmNodeId === place.id),
          },
        };
  });
  const nodes: MapNode[] = [
    { id: 'links', type: 'links', position: { x: 0, y: 0 }, origin: [0, 0], width: 1, height: 1, zIndex: -1, focusable: false, data: { layout, openId, subscribe } },
    ...placeNodes,
  ];
  return (
    <Box
      role="region"
      aria-describedby="fleet-map-help"
      aria-label={t('fleet.map.label')}
      data-testid="fleet-map"
      onFocus={({ target }) => {
        const id = target.matches(':focus-visible') && target.closest<HTMLElement>('.react-flow__node')?.dataset.id;
        const place = id && layout.byId.get(id);
        if (!place) return;
        setHasMoved(true);
        void setCenter(place.x, place.y, { zoom: getZoom(), duration: MOVE_MS });
      }}
      sx={{ height: 'max(360px, calc(100dvh - var(--app-bar-height) - var(--active-subnav-height, 0px) - 200px))', border: 1, borderColor: 'divider', borderRadius: 1, overflow: 'hidden', '--xy-background-color': 'transparent' }}
    >
      <Box id="fleet-map-help" sx={visuallyHidden}>{t('fleet.map.keyboardHelp')}</Box>
      <NamesOnMap nodes={placeNodes}>
        <ReactFlow
          nodes={nodes}
          nodeTypes={NODE_TYPES}
          nodeOrigin={[0.5, 0.5]}
          minZoom={0.1}
          maxZoom={3}
          nodesDraggable={false}
          nodesConnectable={false}
          nodesFocusable={false}
          elementsSelectable={false}
          onMoveStart={(event) => { if (event) setHasMoved(true); }}
          proOptions={{ hideAttribution: true }}
          ariaLabelConfig={{
            'controls.ariaLabel': t('fleet.map.controls'),
            'controls.zoomIn.ariaLabel': t('fleet.map.zoomIn'),
            'controls.zoomOut.ariaLabel': t('fleet.map.zoomOut'),
            'controls.fitView.ariaLabel': t('fleet.map.fit'),
            'minimap.ariaLabel': t('fleet.map.small'),
          }}
        >
          <InView layout={layout} openId={openId} hasMoved={hasMoved} />
          <Controls showInteractive={false} fitViewOptions={{ ...ALL, duration: MOVE_MS }} onFitView={() => setHasMoved(false)} />
          {hasMoved && (
            <Box sx={{ display: { xs: 'none', sm: 'contents' } }}>
              <MiniMap pannable zoomable nodeBorderRadius={99} nodeColor={({ type }) => (type === 'links' ? 'transparent' : palette.text.secondary)} />
            </Box>
          )}
        </ReactFlow>
      </NamesOnMap>
    </Box>
  );
}

/** The machines around this computer, with the teams that work there. */
export default function MachinesMap(props: MachinesMapProps) {
  return <ReactFlowProvider><MapOfMachines {...props} /></ReactFlowProvider>;
}
