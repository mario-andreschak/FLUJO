'use client';

import { useEffect, useMemo, useState, type CSSProperties } from 'react';
import { Box } from '@mui/material';
import { visuallyHidden } from '@mui/utils';
import { Controls, MiniMap, ReactFlow, ReactFlowProvider, useNodesData, useReactFlow, useViewportStore, type MiniMapNodeProps, type Node, type NodeProps, type NodeTypes } from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { FleetMachineView, FleetSwarmSummary } from '@/shared/types/fleet';
import { STATE_KEYS } from '../fleetText';
import { MACHINE_RADIUS, layoutFleet, type FleetLayout } from '../layout';
import { machineName, type Shown } from '../page/machineWords';
import { keyOf, openedOf, type Everything } from '../page/machineOrder';
import { teamState } from '../page/teamWords';
import type { Opened } from '../page/useMachinesAddress';
import type { FleetEventListener } from '../useFleetOverview';
import Links from './Links';
import type { PlaceOnMap } from './names';
import Places, { zoomOf } from './Places';

type MachinesNode = Node<{
  layout: FleetLayout;
  places: readonly PlaceOnMap[];
  openId?: string;
  onOpen: (opened: Opened) => void;
  subscribe: MachinesMapProps['subscribe'];
}, 'machines'>;

/** All machines and teams with the lines between them: one part of the map, so it moves as one however many there are. */
function Machines({ data: { layout, places, openId, onOpen, subscribe }, positionAbsoluteX, positionAbsoluteY }: NodeProps<MachinesNode>) {
  const zoom = useViewportStore(zoomOf);
  return (
    <div style={{ position: 'absolute', left: -positionAbsoluteX, top: -positionAbsoluteY, '--zoom': zoom } as CSSProperties}>
      <Links layout={layout} openId={openId} subscribe={subscribe} />
      <Places places={places} onOpen={onOpen} />
    </div>
  );
}

function SmallMachines({ id }: MiniMapNodeProps) {
  const places = useNodesData<MachinesNode>(id)?.data.places ?? [];
  return <path d={places.map(({ x, y }) => `M ${x} ${y} h 0`).join(' ')} stroke="var(--text-2)" strokeWidth={MACHINE_RADIUS * 2} strokeLinecap="round" />;
}

const NODE_TYPES: NodeTypes = { machines: Machines };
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
  const { setCenter, getZoom } = useReactFlow();
  const [hasMoved, setHasMoved] = useState(false);
  const layout = useMemo(() => {
    const isOnMap = (team: FleetSwarmSummary) => !teamState(team, words).isOver || keyOf(openedOf({ kind: 'team', team }, thisMachine.machineId)) === openKey;
    return layoutFleet(thisMachine, [...machines], teams.filter(isOnMap));
  }, [thisMachine, machines, teams, openKey, words]);
  const places = useMemo(() => {
    const members = Map.groupBy(layout.nodes.filter((node) => node.kind === 'agent'), ({ swarmNodeId }) => swarmNodeId);
    return layout.nodes.flatMap((place): PlaceOnMap[] => {
      if (place.kind === 'agent') return [];
      const opened = openedOf(place.kind === 'machine' ? { kind: 'machine', machine: place.machine } : { kind: 'team', team: place.swarm }, thisMachine.machineId);
      const shared = { id: place.id, x: place.x, y: place.y, r: place.r, opened, href: hrefOf(opened), isOpen: keyOf(opened) === openKey };
      if (place.kind === 'machine') {
        const shown = stateOf(place.machine);
        const brief = t(STATE_KEYS[shown.state === 'failed' ? 'failed' : place.machine.state]);
        return [{ ...shared, name: machineName(place.machine, words), shown, brief, isThis: place.machine.isThis, machine: place.machine }];
      }
      const shown = teamState(place.swarm, words);
      return [{ ...shared, name: place.swarm.title, shown, brief: shown.text, isNameAbove: place.y < (layout.byId.get(place.machineId)?.y ?? 0), members: members.get(place.id) }];
    });
  }, [layout, thisMachine, openKey, hrefOf, stateOf, words, t]);
  const openId = places.find(({ isOpen }) => isOpen)?.id;
  const [left, right] = [Math.min(...places.map(({ x, r }) => x - r)), Math.max(...places.map(({ x, r }) => x + r))];
  const [top, bottom] = [Math.min(...places.map(({ y, r }) => y - r)), Math.max(...places.map(({ y, r }) => y + r))];
  const nodes: MachinesNode[] = [{
    id: 'machines', type: 'machines', position: { x: left, y: top }, width: right - left, height: bottom - top, focusable: false,
    data: { layout, places, openId, onOpen, subscribe },
  }];
  return (
    <Box
      role="region"
      aria-describedby="fleet-map-help"
      aria-label={t('fleet.map.label')}
      data-testid="fleet-map"
      onFocus={({ target }) => {
        const id = target.matches(':focus-visible') && target.closest<HTMLElement>('[data-place]')?.dataset.place;
        const place = id && layout.byId.get(id);
        if (!place) return;
        setHasMoved(true);
        void setCenter(place.x, place.y, { zoom: getZoom(), duration: MOVE_MS });
      }}
      sx={{ height: 'max(360px, calc(var(--page-height) - 200px))', border: 1, borderColor: 'divider', borderRadius: 1, overflow: 'hidden', '--xy-background-color': 'transparent' }}
    >
      <Box id="fleet-map-help" sx={visuallyHidden}>{t('fleet.map.keyboardHelp')}</Box>
      <ReactFlow
        nodes={nodes}
        nodeTypes={NODE_TYPES}
        minZoom={0.03}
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
            <MiniMap pannable zoomable nodeComponent={SmallMachines} />
          </Box>
        )}
      </ReactFlow>
    </Box>
  );
}

/** The machines around this computer, with the teams that work there. */
export default function MachinesMap(props: MachinesMapProps) {
  return <ReactFlowProvider><MapOfMachines {...props} /></ReactFlowProvider>;
}
