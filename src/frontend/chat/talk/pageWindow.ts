import type { MessagePage } from '@/shared/types/chatPage';
import type { TalkTurn } from './types';

export interface MessagesInView {
  /** Messages that stand on the page, and not inside folded work or a closed group of steps. */
  drawn: ReadonlySet<string>;
  /** The ones of them that are not far from what is visible. */
  near: ReadonlySet<string>;
}

/**
 * The messages of the pages to let go of: pages far from what is visible, and pages inside long folded work or a long
 * closed group. What stands directly beside a near page stays, so that opening work shows something at once, and so do the newest
 * messages, so that going to the end is instant.
 */
export function farMessages(
  pages: readonly MessagePage[], turns: readonly TalkTurn[], { drawn, near }: MessagesInView,
): ReadonlySet<string> {
  const isWhole = new Map(turns.flatMap(turn =>
    turn.messages.map(message => [message.id, turn.hasBegin && turn.hasEnd] as const)));
  const holds = (page: MessagePage | undefined, ids: ReadonlySet<string>) =>
    page !== undefined && page.messages.some(message => ids.has(message.id));
  const far = pages.filter((page, index) => {
    if (holds(page, near) || (page === pages.at(-1) && page.after === undefined)) return false;
    if (holds(page, drawn)) return true;
    return !holds(pages[index - 1], near) && !holds(pages[index + 1], near)
      && page.messages.every(message => isWhole.get(message.id) !== false);
  });
  return new Set(far.flatMap(page => page.messages.map(message => message.id)));
}
