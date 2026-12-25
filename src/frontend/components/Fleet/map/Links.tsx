'use client';

import { useEffect, useState } from 'react';
import { useTheme } from '@mui/material/styles';
import { useTimeout } from '@/frontend/hooks/timing';
import type { FleetEvent, FleetRoute } from '@/shared/types/fleet';
import type { FleetLayout, MapLink } from '../layout';
import type { FleetEventListener } from '../useFleetOverview';
import { litLinks } from './litLinks';

type Subscribe = (listener: FleetEventListener) => () => void;

const LIT_MS = 1_300;
const ROUTE_DASHES: Partial<Record<FleetRoute, string>> = { reverse: '7 6', relay: '2 6', none: '1 9' };

/** One path for all lines that look the same, so a thousand of them cost no more than one. */
function Lines({ links, route, color, width = 1.5 }: { links: readonly MapLink[]; route: FleetRoute; color: string; width?: number }) {
  return (
    <path
      d={links.map(({ from, control, to }) => `M ${from.x} ${from.y} Q ${control.x} ${control.y} ${to.x} ${to.y}`).join(' ')}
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
  return <g data-testid="lit-links">{links.map((link) => <Lines key={link.id} links={[link]} route={link.route} color={color} width={2.5} />)}</g>;
}

function LitLines({ layout, subscribe }: { layout: FleetLayout; subscribe: Subscribe }) {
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

/** The rings the machines stand on, and a line to every machine and team. */
export default function Links({ layout, openId, subscribe }: { layout: FleetLayout; openId?: string; subscribe: Subscribe }) {
  const { palette } = useTheme();
  const colorOf = (link: MapLink) => {
    const target = layout.byId.get(link.toId);
    if (link.toId === openId) return palette.primary.main;
    if (target?.kind !== 'machine') return palette.divider;
    if (target.machine.state === 'failed') return palette.error.main;
    return target.machine.state === 'online' ? palette.text.secondary : palette.divider;
  };
  const alike = Object.values(Object.groupBy(layout.links, (link) => `${link.route} ${colorOf(link)}`));
  return (
    <svg aria-hidden="true" width={1} height={1} style={{ position: 'absolute', overflow: 'visible', pointerEvents: 'none' }}>
      {layout.rings.map((radius) => (
        <circle key={radius} r={radius} fill="none" stroke={palette.divider} strokeDasharray="2 7" vectorEffect="non-scaling-stroke" />
      ))}
      {alike.map((links = []) => <Lines key={links[0].id} links={links} route={links[0].route} color={colorOf(links[0])} />)}
      <LitLines layout={layout} subscribe={subscribe} />
    </svg>
  );
}
