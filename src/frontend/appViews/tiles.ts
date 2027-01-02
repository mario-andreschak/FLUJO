import type { TileSize } from './views';

/** Between the tiles, and how high a row of the grid is. */
export const GAP = 12;
export const ROW = 92;

/** Narrower than this the tiles stand below one another. */
const ROOM_FOR_TWO = 560;
const COLUMN = 212;
const MOST_COLUMNS = 12;
const LEAST_ROWS = 2;

/** A usual tile has two columns, so there is always an even number of them, and no gap beside the last one. */
export function columnsFor(width: number): number {
  if (width < ROOM_FOR_TWO) return 1;
  return Math.min(MOST_COLUMNS, 2 * Math.max(1, Math.floor((width + GAP) / (2 * (COLUMN + GAP)))));
}

const clamp = (value: number, least: number, most: number) => Math.min(Math.max(value, least), most);

/** What fits. A tile that is wider elsewhere takes the whole width here. */
export const fitted = ({ width, height }: TileSize, columns: number): TileSize => ({ width: clamp(width, 1, columns), height: Math.max(height, LEAST_ROWS) });

/** How large a tile is whose corner is pulled there. */
export function sizeAt(corner: { x: number; y: number }, at: { left: number; top: number }, columns: number, width: number): TileSize {
  const column = (width + GAP) / columns;
  return fitted({ width: Math.round((corner.x - at.left + GAP) / column), height: Math.round((corner.y - at.top + GAP) / (ROW + GAP)) }, columns);
}

interface Place {
  id: string;
  rect: Pick<DOMRect, 'left' | 'right' | 'top' | 'bottom'>;
}

export interface TileDrop {
  /** Beside this one. */
  id: string;
  isBehind: boolean;
}

const away = (value: number, from: number, to: number) => Math.max(from - value, 0, value - to);

/** Where a tile goes that is let go at this point. Nowhere new on itself. */
export function dropAt({ x, y }: { x: number; y: number }, places: readonly Place[], pulled: string, columns: number): TileDrop | undefined {
  const far = ({ rect }: Place) => Math.hypot(away(x, rect.left, rect.right), away(y, rect.top, rect.bottom));
  const nearest = places.reduce<Place | undefined>((best, place) => !best || far(place) < far(best) ? place : best, undefined);
  if (!nearest || nearest.id === pulled) return undefined;
  const { left, right, top, bottom } = nearest.rect;
  return { id: nearest.id, isBehind: columns === 1 ? y > (top + bottom) / 2 : x > (left + right) / 2 };
}
