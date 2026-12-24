import type { MessagePage } from '@/shared/types/chatPage';
import type { TalkTurn } from './types';

/** Heights of the view between what is visible and the end of what is loaded, below which the next page is read. */
const READ_AHEAD = 3;
/** Heights of the view behind which a page is let go. More than one page further than what is read ahead. */
const KEPT = 12;

export interface TurnDistance {
  nearest: number;
  top: number;
  bottom: number;
}

export interface PageWindow {
  before: string[];
  after: string[];
  /** All pages, when none is far away. */
  kept: readonly MessagePage[];
}

/**
 * Which pages to read and which to let go, by how far they are from what is visible. A turn is never cut by letting
 * go of a part of it, and the newest messages stay, so that going to the end is instant.
 */
export function pageWindowOf(
  pages: readonly MessagePage[],
  turns: readonly TalkTurn[],
  distances: ReadonlyMap<string, TurnDistance>,
): PageWindow {
  const turnOf = new Map(turns.flatMap(turn => turn.messages.map(message => [message.id, turn.key] as const)));
  const distancesIn = (some: readonly MessagePage[]) => some.flatMap(page => page.messages).flatMap(message =>
    distances.get(turnOf.get(message.id) ?? '') ?? []);
  const kept = pages.filter(page => {
    const own = distancesIn([page]);
    return !own.length || own.some(({ nearest }) => nearest < KEPT) || (page === pages.at(-1) && page.after === undefined);
  });
  return {
    before: pages.flatMap(({ before }, index) => {
      const top = distancesIn(pages.slice(index))[0]?.top ?? 0;
      return before !== undefined && top < READ_AHEAD ? [before] : [];
    }),
    after: pages.flatMap(({ after }, index) => {
      const bottom = distancesIn(pages.slice(0, index + 1)).at(-1)?.bottom ?? 0;
      return after !== undefined && bottom < READ_AHEAD ? [after] : [];
    }),
    kept,
  };
}
