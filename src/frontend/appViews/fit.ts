import type { Side } from './views';

/** A folded side: its tabs below one another, or beside one another. */
export const RAIL = { left: 44, right: 44, top: 40, bottom: 40 } as const;
/** What a side needs to be of use. */
export const LEAST: Record<Side, number> = { left: 260, right: 260, top: 160, bottom: 160 };
/** What the talk keeps. */
const TALK = { width: 420, height: 280 };
/** Narrower than this only one side is open at a time. */
const ROOM_FOR_ONE = 900;

export interface Wish {
  side: Side;
  /** How large the person made it. */
  size: number;
  isFolded: boolean;
  usedAt: number;
}

export interface Fitted {
  isOpen: boolean;
  size: number;
  /** How large it can be now. */
  most: number;
}

const isBeside = (side: Side) => side === 'left' || side === 'right';

/**
 * Which sides are open, and how large. The talk keeps its room: what does not fit is folded to its tabs, the one used longest
 * ago first, and opens again by itself when there is room. The one used last is always open: then the talk makes room.
 */
export function fitSides(wishes: readonly Wish[], room: { width: number; height: number }): Partial<Record<Side, Fitted>> {
  let open = wishes.filter(({ isFolded }) => !isFolded).sort((left, right) => right.usedAt - left.usedAt);
  const isOpen = (side: Side) => open.some(wish => wish.side === side);
  /** What the sides have together, across the page or from top to bottom, when the talk keeps its room. */
  const left = (beside: boolean) => {
    const rails = wishes.filter(({ side }) => isBeside(side) === beside && !isOpen(side)).reduce((sum, { side }) => sum + RAIL[side], 0);
    return (beside ? room.width - TALK.width : room.height - TALK.height) - rails;
  };
  const along = (beside: boolean) => open.filter(({ side }) => isBeside(side) === beside);
  const isTooMuch = (beside: boolean) => along(beside).reduce((sum, { side }) => sum + LEAST[side], 0) > left(beside);
  if (room.width < ROOM_FOR_ONE) open = open.slice(0, 1);
  for (const beside of [true, false]) {
    while (along(beside).length > 1 && isTooMuch(beside)) {
      const oldest = along(beside).at(-1)!;
      open = open.filter(wish => wish !== oldest);
    }
  }
  if (open.length > 1) {
    for (const beside of [true, false]) {
      const [only] = along(beside);
      if (only && isTooMuch(beside) && only !== open[0]) open = open.filter(wish => wish !== only);
    }
  }
  const sizes = new Map<Side, Omit<Fitted, 'isOpen'>>();
  for (const beside of [true, false]) {
    let free = Math.max(0, left(beside) - along(beside).reduce((sum, { side }) => sum + LEAST[side], 0));
    const given = along(beside).map(({ side, size }) => {
      const more = Math.max(0, Math.min(size - LEAST[side], free));
      free -= more;
      return { side, size: Math.round(LEAST[side] + more) };
    });
    for (const { side, size } of given) sizes.set(side, { size, most: Math.round(size + free) });
  }
  return Object.fromEntries(wishes.map(({ side }) => [side, { isOpen: sizes.has(side), size: RAIL[side], most: RAIL[side], ...sizes.get(side) }]));
}
