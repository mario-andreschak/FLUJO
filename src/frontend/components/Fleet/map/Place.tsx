'use client';

import type { ReactNode } from 'react';
import { Box, ButtonBase } from '@mui/material';
import { useTheme } from '@mui/material/styles';
import type { NodeProps } from '@xyflow/react';
import { CutText } from '@/frontend/components/ui';
import { MACHINE_ICONS } from '../page/MachineIcon';
import { showsState } from './names';
import { useMapZoom, useNameWidth } from './NamesOnMap';
import type { MachineNode, PlaceData, TeamNode } from './nodes';

const SMALLEST_ICON = 20;

const plain = (event: React.MouseEvent) => event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey;

function Place({ id, data: { name, shown, href, isOpen, isNameAbove = false, onOpen }, size, children }: { id: string; data: PlaceData; size: number; children: ReactNode }) {
  const zoom = useMapZoom();
  const width = useNameWidth(id);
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
        title={width === undefined ? name : undefined}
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
        {width !== undefined && (
          <Box
            aria-hidden="true"
            sx={{
              position: 'absolute', [isNameAbove ? 'bottom' : 'top']: '100%', left: '50%', width, py: 0.5, textAlign: 'center',
              transformOrigin: isNameAbove ? 'bottom center' : 'top center', transform: `translateX(-50%) scale(${1 / zoom})`,
            }}
          >
            <Box sx={{ width: 'fit-content', maxWidth: 1, mx: 'auto', px: 0.5, borderRadius: 0.5, bgcolor: 'background.default' }}>
              <CutText variant="body2" component="div" keepEnd={5} sx={{ justifyContent: 'center', fontWeight: 600 }}>{name}</CutText>
              {showsState(isOpen, zoom) && <CutText variant="body2" component="div" color={hasProblem ? 'error' : 'textSecondary'}>{shown.text}</CutText>}
            </Box>
          </Box>
        )}
      </ButtonBase>
    </Box>
  );
}

export function MachinePlace({ id, data }: NodeProps<MachineNode>) {
  const { machine, r } = data.place;
  const Icon = MACHINE_ICONS[machine.kind];
  const zoom = useMapZoom();
  const isAwake = machine.state !== 'sleeping' && machine.state !== 'offline' && machine.state !== 'unknown';
  return (
    <Place id={id} data={data} size={r * 2}>
      <Icon sx={{ fontSize: Math.min(Math.max(r, SMALLEST_ICON / zoom), r * 1.4), color: isAwake ? 'text.primary' : 'text.disabled' }} />
    </Place>
  );
}

/** One dot for each member around the one who leads; those who work are in the accent colour. */
export function TeamPlace({ id, data }: NodeProps<TeamNode>) {
  const { palette } = useTheme();
  const { place, members } = data;
  const lead = members.find((member) => member.lead);
  const colorOf = (state: string) => (state === 'working' ? palette.primary.main : state === 'failed' ? palette.error.main : palette.text.secondary);
  return (
    <Place id={id} data={data} size={place.r * 2}>
      <svg viewBox={`${place.x - place.r} ${place.y - place.r} ${place.r * 2} ${place.r * 2}`} width="100%" height="100%">
        {lead && members.map(({ id, x, y }) => <line key={id} x1={lead.x} y1={lead.y} x2={x} y2={y} stroke={palette.divider} />)}
        {members.map(({ id, x, y, r, member }) => <circle key={id} cx={x} cy={y} r={r} fill={colorOf(member.state)} />)}
      </svg>
    </Place>
  );
}
