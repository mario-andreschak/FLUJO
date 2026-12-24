'use client';

import type { ReactNode } from 'react';
import { Box, ButtonBase } from '@mui/material';
import { useTheme } from '@mui/material/styles';
import { useViewportStore, type NodeProps, type ViewportStore } from '@xyflow/react';
import { CutText } from '@/frontend/components/ui';
import { MACHINE_ICONS } from '../page/MachineIcon';
import type { MachineNode, PlaceData, TeamNode } from './nodes';

/** In steps, so names are not drawn anew with every small movement. */
const zoomOf = ({ transform }: ViewportStore) => Math.max(Math.round(transform[2] * 20) / 20, 0.05);
const NARROWEST_NAME = 64;
const SMALLEST_ICON = 20;
const ZOOM_WITH_STATES = 0.65;
const ZOOM_WITH_TEAMS = 0.6;

const plain = (event: React.MouseEvent) => event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey;

function Place({ data: { name, shown, href, isOpen, nameRoom, isNameAbove = false, onOpen }, size, showsName, children }: { data: PlaceData; size: number; showsName: (zoom: number) => boolean; children: ReactNode }) {
  const zoom = useViewportStore(zoomOf);
  const width = nameRoom * zoom;
  const hasName = isOpen || (showsName(zoom) && width >= NARROWEST_NAME);
  const hasProblem = shown.state === 'failed';
  return (
    <Box sx={{ position: 'relative', width: size, height: size }}>
      <ButtonBase
        href={href}
        onClick={(event) => {
          if (!plain(event)) return;
          event.preventDefault();
          onOpen();
        }}
        aria-label={`${name}, ${shown.text}`}
        aria-current={isOpen ? 'true' : undefined}
        title={hasName ? undefined : name}
        className="nodrag"
        sx={{
          width: 1,
          height: 1,
          borderRadius: '50%',
          border: isOpen || hasProblem ? 2 : 1,
          borderColor: isOpen ? 'primary.main' : hasProblem ? 'error.main' : 'divider',
          bgcolor: 'background.paper',
          '&:hover': { borderColor: isOpen ? 'primary.main' : 'text.secondary' },
        }}
      >
        {children}
        {hasName && (
          <Box
            aria-hidden="true"
            sx={{
              position: 'absolute', [isNameAbove ? 'bottom' : 'top']: '100%', left: '50%', width: Math.max(width, NARROWEST_NAME * 1.5), py: 0.5,
              textShadow: ({ palette }) => Array(4).fill(`0 0 3px ${palette.background.default}`).join(),
              transformOrigin: isNameAbove ? 'bottom center' : 'top center', transform: `translateX(-50%) scale(${1 / zoom})`, textAlign: 'center',
            }}
          >
            <CutText variant="body2" component="div" sx={{ fontWeight: 600 }}>{name}</CutText>
            {(isOpen || zoom >= ZOOM_WITH_STATES) && <CutText variant="body2" component="div" color={hasProblem ? 'error' : 'textSecondary'}>{shown.text}</CutText>}
          </Box>
        )}
      </ButtonBase>
    </Box>
  );
}

export function MachinePlace({ data }: NodeProps<MachineNode>) {
  const { machine, r } = data.place;
  const Icon = MACHINE_ICONS[machine.kind];
  const zoom = useViewportStore(zoomOf);
  const isAwake = machine.state !== 'sleeping' && machine.state !== 'offline' && machine.state !== 'unknown';
  return (
    <Place data={data} size={r * 2} showsName={() => true}>
      <Icon sx={{ fontSize: Math.min(Math.max(r, SMALLEST_ICON / zoom), r * 1.4), color: isAwake ? 'text.primary' : 'text.disabled' }} />
    </Place>
  );
}

/** One dot for each member around the one who leads; those who work are in the accent colour. */
export function TeamPlace({ data }: NodeProps<TeamNode>) {
  const { palette } = useTheme();
  const { place, members } = data;
  const lead = members.find((member) => member.lead);
  const colorOf = (state: string) => (state === 'working' ? palette.primary.main : state === 'failed' ? palette.error.main : palette.text.secondary);
  return (
    <Place data={data} size={place.r * 2} showsName={(zoom) => zoom >= ZOOM_WITH_TEAMS}>
      <svg viewBox={`${place.x - place.r} ${place.y - place.r} ${place.r * 2} ${place.r * 2}`} width="100%" height="100%">
        {lead && members.map(({ id, x, y }) => <line key={id} x1={lead.x} y1={lead.y} x2={x} y2={y} stroke={palette.divider} />)}
        {members.map(({ id, x, y, r, member }) => <circle key={id} cx={x} cy={y} r={r} fill={colorOf(member.state)} />)}
      </svg>
    </Place>
  );
}
