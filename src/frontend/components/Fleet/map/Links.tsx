'use client';

import { useEffect, useState } from 'react';
import { useTheme } from '@mui/material/styles';
import type { NodeProps } from '@xyflow/react';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useTimeout } from '@/frontend/hooks/timing';
import type { FleetEvent, FleetRoute } from '@/shared/types/fleet';
import { groupName } from '../fleetText';
import type { MapLink } from '../layout';
import type { FleetEventListener } from '../useFleetOverview';
import { litLinks } from './litLinks';
import type { LinksNode } from './nodes';

const LIT_MS = 1_300;
const ROUTE_DASHES: Partial<Record<FleetRoute, string>> = { reverse: '7 6', relay: '2 6', none: '1 9' };

function Line({ link: { from, control, to, route }, color, width = 1.5 }: { link: MapLink; color: string; width?: number }) {
  return (
    <path
      d={`M ${from.x} ${from.y} Q ${control.x} ${control.y} ${to.x} ${to.y}`}
      fill="none"
      stroke={color}
      strokeWidth={width}
      strokeLinecap="round"
      strokeDasharray={ROUTE_DASHES[route]}
      vectorEffect="non-scaling-stroke"
    />
  );
}

/** The lines one event ran along, lit for a moment. */
function Lit({ links, color, onEnd }: { links: MapLink[]; color: string; onEnd: () => void }) {
  useTimeout(onEnd, LIT_MS);
  return <g data-testid="lit-links">{links.map((link) => <Line key={link.id} link={link} color={color} width={2.5} />)}</g>;
}

function LitLines({ layout, subscribe }: { layout: LinksNode['data']['layout']; subscribe: (listener: FleetEventListener) => () => void }) {
  const { palette } = useTheme();
  const [events, setEvents] = useState<FleetEvent[]>([]);
  useEffect(() => subscribe((event) => setEvents((now) => [...now, event])), [subscribe]);
  return events.map((event) => {
    const ids = litLinks(event, layout);
    return (
      <Lit
        key={event.id}
        links={layout.links.filter(({ id }) => ids.includes(id))}
        color={event.problem ? palette.error.main : palette.primary.main}
        onEnd={() => setEvents((now) => now.filter((entry) => entry !== event))}
      />
    );
  });
}

/** The rings, one for each kind of place, and a line to every machine and team. */
export default function Links({ data: { layout, openId, subscribe } }: NodeProps<LinksNode>) {
  const { palette, typography } = useTheme();
  const { t, formatNumber } = useI18n();
  const colorOf = (link: MapLink) => {
    const target = layout.byId.get(link.toId);
    if (link.toId === openId) return palette.primary.main;
    if (target?.kind !== 'machine') return palette.divider;
    if (target.machine.state === 'failed') return palette.error.main;
    return target.machine.state === 'online' ? palette.text.secondary : palette.divider;
  };
  return (
    <svg aria-hidden="true" width={1} height={1} style={{ display: 'block', overflow: 'visible', pointerEvents: 'none' }}>
      {layout.rings.map(({ group, radius }) => (
        <circle key={group} r={radius} fill="none" stroke={palette.divider} strokeDasharray="2 7" vectorEffect="non-scaling-stroke" />
      ))}
      {layout.links.map((link) => <Line key={link.id} link={link} color={colorOf(link)} />)}
      <LitLines layout={layout} subscribe={subscribe} />
      {layout.rings.map(({ group, radius, labelAngle, count }) => (
        <text
          key={group}
          x={Math.cos(labelAngle) * radius}
          y={Math.sin(labelAngle) * radius}
          textAnchor="middle"
          dominantBaseline="central"
          fontSize={typography.body2.fontSize}
          fill={palette.text.secondary}
          stroke={palette.background.default}
          strokeWidth={8}
          paintOrder="stroke"
        >
          {groupName(group, t)} · {formatNumber(count)}
        </text>
      ))}
    </svg>
  );
}
