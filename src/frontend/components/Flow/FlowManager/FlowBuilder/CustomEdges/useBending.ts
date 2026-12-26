import { useContext, useRef, useState, type MouseEvent, type PointerEvent } from 'react';
import { useReactFlow } from '@xyflow/react';
import { MapEditingContext } from '../Canvas/mapEditing';
import { nearestGap, type PathSegment, type Point } from './orthogonalPath';

/** Below this many pixels a hand only clicked. */
const CLICK_MOVES = 4;

interface Drag {
  index: number;
  pointer: number;
  from: Point;
  points: Point[];
  hasMoved: boolean;
}

/** Bends a connection: pull the line anywhere, move a bend, or remove it with a double click. */
export function useBending(edgeId: string, saved: Point[]) {
  const map = useContext(MapEditingContext);
  const { screenToFlowPosition } = useReactFlow();
  const [moving, setMoving] = useState<Point[]>();
  const drag = useRef<Drag>(undefined);
  const hasBent = useRef(false);
  const points = moving ?? saved;

  const placeOf = (event: PointerEvent) => screenToFlowPosition({ x: event.clientX, y: event.clientY });
  const start = (event: PointerEvent, index: number, from: Point[]) => {
    hasBent.current = false;
    drag.current = { index, pointer: event.pointerId, from: { x: event.clientX, y: event.clientY }, points: from, hasMoved: false };
    (event.target as Element).setPointerCapture(event.pointerId);
  };
  const moved = (event: PointerEvent, { points: from, index }: Drag) => from.map((point, place) => place === index ? placeOf(event) : point);

  const whileDown = {
    onPointerMove: (event: PointerEvent) => {
      const now = drag.current;
      if (!now || event.pointerId !== now.pointer) return;
      now.hasMoved ||= Math.hypot(event.clientX - now.from.x, event.clientY - now.from.y) >= CLICK_MOVES;
      if (now.hasMoved) setMoving(moved(event, now));
    },
    onPointerUp: (event: PointerEvent) => {
      const now = drag.current;
      if (!now || event.pointerId !== now.pointer) return;
      drag.current = undefined;
      hasBent.current = now.hasMoved;
      if (!now.hasMoved) return;
      map?.bend?.(edgeId, moved(event, now));
      setMoving(undefined);
    },
    onPointerCancel: () => {
      drag.current = undefined;
      setMoving(undefined);
    },
    onClick: (event: MouseEvent) => {
      if (hasBent.current) event.stopPropagation();
      hasBent.current = false;
    },
  };

  return {
    points,
    isBending: moving !== undefined,
    onLine: (segments: PathSegment[]) => ({
      ...whileDown,
      onPointerDown: (event: PointerEvent) => {
        if (event.button !== 0) return;
        const place = placeOf(event);
        const index = segments.length ? nearestGap(place, segments) : 0;
        start(event, index, points.toSpliced(index, 0, place));
      },
    }),
    onPoint: (index: number) => ({
      ...whileDown,
      onPointerDown: (event: PointerEvent) => {
        if (event.button !== 0) return;
        event.stopPropagation();
        start(event, index, points);
      },
      onDoubleClick: (event: MouseEvent) => {
        event.stopPropagation();
        const left = points.filter((_, place) => place !== index);
        map?.bend?.(edgeId, left.length ? left : null);
      },
    }),
  };
}
