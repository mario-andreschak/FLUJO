'use client';

import { memo, useMemo, useState, type CSSProperties } from 'react';
import { useViewportStore, type ViewportStore } from '@xyflow/react';
import { MACHINE_ICONS } from '../page/MachineIcon';
import type { Opened } from '../page/useMachinesAddress';
import { isFarAt, namesThatFit, type NameOnMap, type PlaceOnMap } from './names';
import styles from './Places.module.css';

/** In steps, so names are not drawn anew with every small movement. */
export const zoomOf = ({ transform }: ViewportStore) => 2 ** (Math.round(Math.log2(transform[2]) * 10) / 10);
const columnOf = (state: ViewportStore) => Math.floor((-state.transform[0] / state.transform[2]) * (zoomOf(state) / state.width));
const rowOf = (state: ViewportStore) => Math.floor((-state.transform[1] / state.transform[2]) * (zoomOf(state) / state.height));

const isPlainClick = (event: React.MouseEvent) => event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey;

const colorOf = (state: string) => (state === 'working' ? 'var(--accent)' : state === 'failed' ? 'var(--bad)' : 'var(--strong)');

function stateOf({ shown, machine }: PlaceOnMap): string | undefined {
  if (shown.state === 'failed') return 'failed';
  if (machine) return ['sleeping', 'offline', 'unknown'].includes(machine.state) ? 'away' : undefined;
  return shown.state === 'working' ? 'working' : 'away';
}

/** A machine's kind, or one dot for each member of a team around the one who leads. */
function Picture({ place: { x, y, r, machine, members = [] } }: { place: PlaceOnMap }) {
  if (machine) {
    const Icon = MACHINE_ICONS[machine.kind];
    return <span className={styles.picture}><Icon /></span>;
  }
  const lead = members.find((member) => member.lead);
  return (
    <svg viewBox={`${x - r} ${y - r} ${r * 2} ${r * 2}`} width="100%" height="100%">
      {lead && members.map((member) => <line key={member.id} x1={lead.x} y1={lead.y} x2={member.x} y2={member.y} stroke="var(--line)" />)}
      {members.map((member) => <circle key={member.id} cx={member.x} cy={member.y} r={member.r} fill={colorOf(member.member.state)} />)}
    </svg>
  );
}

interface PlaceProps { place: PlaceOnMap; onOpen: (opened: Opened) => void; isDot: boolean; name?: NameOnMap }

const Place = memo(function Place({ place, onOpen, isDot, name }: PlaceProps) {
  const [isLookedAt, setIsLookedAt] = useState(false);
  const says = isLookedAt ? place.shown.text : name?.says;
  return (
    <a
      href={place.href}
      onClick={(event) => {
        if (!isPlainClick(event)) return;
        event.preventDefault();
        onOpen(place.opened);
      }}
      aria-label={`${place.name}, ${place.shown.text}`}
      aria-current={place.isOpen ? 'true' : undefined}
      onPointerEnter={() => setIsLookedAt(true)}
      onPointerLeave={() => setIsLookedAt(false)}
      onFocus={() => setIsLookedAt(true)}
      onBlur={() => setIsLookedAt(false)}
      draggable={false}
      data-place={place.id}
      data-state={stateOf(place)}
      data-this={place.isThis || undefined}
      data-named={name ? true : undefined}
      data-looked-at={isLookedAt || undefined}
      className={isDot && !place.isThis ? `${styles.place} ${styles.far}` : styles.place}
      style={{ '--x': place.x, '--y': place.y, '--r': place.r } as CSSProperties}
    >
      {(!isDot || place.isThis) && <Picture place={place} />}
      {(name || isLookedAt) && (
        <span
          aria-hidden="true"
          className={styles.name}
          data-side={name?.side ?? (place.isNameAbove ? 'above' : 'below')}
          style={{ maxWidth: isLookedAt ? undefined : name?.width, '--lines': isLookedAt ? 'none' : name?.nameLines } as CSSProperties}
        >
          <span className={styles.called}>{place.name}</span>
          {says && <span className={styles.says}>{says}</span>}
        </span>
      )}
    </a>
  );
});

/** Far away every place is a dot. Close by, those in view and around it have their picture and their name. */
export default function Places({ places, onOpen }: { places: readonly PlaceOnMap[]; onOpen: (opened: Opened) => void }) {
  const zoom = useViewportStore(zoomOf);
  const column = useViewportStore(columnOf);
  const row = useViewportStore(rowOf);
  const width = useViewportStore((state) => state.width);
  const height = useViewportStore((state) => state.height);
  const near = useMemo(() => {
    if (isFarAt(zoom)) return new Set<PlaceOnMap>();
    const isAround = (at: number, first: number, size: number) => !size || (at > (first - 0.5) * size && at < (first + 2.5) * size);
    return new Set(places.filter(({ x, y }) => isAround(x * zoom, column, width) && isAround(y * zoom, row, height)));
  }, [places, zoom, column, row, width, height]);
  const names = useMemo(() => namesThatFit(isFarAt(zoom) ? places : [...near], zoom, { width: width || Infinity, height: height || Infinity }), [places, near, zoom, width, height]);
  return places.map((place) => <Place key={place.id} place={place} onOpen={onOpen} isDot={!near.has(place)} name={names.get(place.id)} />);
}
