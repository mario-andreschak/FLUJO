'use client';

import { createContext, useContext, useMemo, type ReactNode } from 'react';
import { useViewportStore, type ViewportStore } from '@xyflow/react';
import { namesThatFit, type PlaceNode } from './names';

/** In steps, so names are not drawn anew with every small movement. */
const zoomOf = ({ transform }: ViewportStore) => 2 ** (Math.round(Math.log2(transform[2]) * 10) / 10);
export const useMapZoom = () => useViewportStore(zoomOf);

const Names = createContext<ReturnType<typeof namesThatFit>>(new Map());

/** The room for the name of a place, in pixels. Missing when there is none. */
export function useNameWidth(id: string): number | undefined {
  const taken = useContext(Names).get(id);
  return taken && taken.half * 2;
}

/** Shares out the room for names anew whenever the map comes nearer or goes farther away. */
export default function NamesOnMap({ nodes, children }: { nodes: readonly PlaceNode[]; children: ReactNode }) {
  const zoom = useMapZoom();
  const names = useMemo(() => namesThatFit(nodes, zoom), [nodes, zoom]);
  return <Names value={names}>{children}</Names>;
}
