import type { Rect, Viewport } from '@xyflow/react';

/** Names of steps are 14 px high on the map. On the screen they are at least 12. */
export const READABLE = 12 / 14;

export interface Room { top: number; side: number; bottom: number }

const AROUND: Room = { top: 24, side: 24, bottom: 24 };

interface Size { width: number; height: number }

/** Along one side of the screen: everything in the middle when it fits, else the step, with nothing empty beyond the first and the last step. */
function shift(start: number, length: number, at: { start: number; length: number }, from: number, space: number, zoom: number): number {
  if (length * zoom <= space) return from + (space - length * zoom) / 2 - start * zoom;
  const wanted = from + space / 2 - (at.start + at.length / 2) * zoom;
  return Math.min(from - start * zoom, Math.max(from + space - (start + length) * zoom, wanted));
}

/** Everything, as large as it fits and not larger than life. When names could not be read that way: the part around `at`, or the beginning. */
export function readableView(all: Rect, at: Rect | undefined, { width, height }: Size, { top, side, bottom }: Room = AROUND): Viewport {
  const space = { width: Math.max(1, width - 2 * side), height: Math.max(1, height - top - bottom) };
  const zoom = Math.max(READABLE, Math.min(1, space.width / all.width, space.height / all.height));
  const middle = at ?? { x: all.x + all.width / 2, y: all.y, width: 0, height: 0 };
  return {
    zoom,
    x: shift(all.x, all.width, { start: middle.x, length: middle.width }, side, space.width, zoom),
    y: shift(all.y, all.height, { start: middle.y, length: middle.height }, top, space.height, zoom),
  };
}

/** Whether the middle of a step is on the screen. */
export function seesOf({ x, y, zoom }: Viewport, { width, height }: Size, step: Rect): boolean {
  const [left, top] = [(step.x + step.width / 2) * zoom + x, (step.y + step.height / 2) * zoom + y];
  return left >= 0 && top >= 0 && left <= width && top <= height;
}
