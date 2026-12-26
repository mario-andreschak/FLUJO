import difference from 'lodash/difference';
import { useCallback, useMemo, useState } from 'react';

const nothing: ReadonlySet<string> = new Set();

/** Several chats at once. `order` are the chats of the list as they are shown, `known` are all it has. */
export function useChoosing(order: readonly string[], known: readonly string[]) {
  const [marked, setMarked] = useState(nothing);
  const [asked, setAsked] = useState(false);
  /** Where a range begins: the chat that was chosen, opened or reached with the arrows last. */
  const [start, setStart] = useState<string>();

  const chosen = useMemo(() => {
    if (!marked.size) return nothing;
    const there = new Set(known);
    return new Set([...marked].filter(id => there.has(id)));
  }, [marked, known]);

  /** The chats of one row. */
  const toggle = useCallback((ids: readonly string[]) => {
    setStart(ids[0]);
    setMarked(before => new Set(ids.every(id => before.has(id)) ? difference([...before], ids) : [...before, ...ids]));
  }, []);

  const chooseUpTo = useCallback((ids: readonly string[], from?: string) => {
    const [first, last] = [order.indexOf(ids[0]), order.indexOf(ids.at(-1) ?? '')];
    if (first < 0) return;
    const begin = [start, from, ids[0]].map(chat => chat === undefined ? -1 : order.indexOf(chat)).find(place => place >= 0)!;
    setStart(order[begin]);
    setMarked(new Set(order.slice(Math.min(begin, first), Math.max(begin, last) + 1)));
  }, [order, start]);

  const chooseAll = useCallback((ids: readonly string[]) => setMarked(new Set(ids)), []);
  const begin = useCallback(() => setAsked(true), []);
  const end = useCallback(() => {
    setAsked(false);
    setMarked(nothing);
    setStart(undefined);
  }, []);

  return { chosen, isChoosing: asked || chosen.size > 0, start, setStart, toggle, chooseUpTo, chooseAll, begin, end };
}

export type Choosing = ReturnType<typeof useChoosing>;
