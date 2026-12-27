import difference from 'lodash/difference';
import { useCallback, useMemo, useRef, useState } from 'react';
import { useKeyChange } from '@/frontend/hooks/useKeyedState';

const nothing: ReadonlySet<string> = new Set();

/** Several chats at once. `order` are the chats of the list as they are shown, `known` are all it has. */
export function useChoosing(list: string, order: readonly string[], known: readonly string[]) {
  const [marked, setMarked] = useState(nothing);
  const [asked, setAsked] = useState(false);
  /** All were chosen: how many the list has, once the server said it, and those of them that are not loaded yet. */
  const [all, setAll] = useState<{ count?: number }>();
  const [notLoaded, setNotLoaded] = useState(nothing);
  const askedForAll = useRef(0);
  const notAll = useCallback(() => {
    askedForAll.current += 1;
    setAll(undefined);
  }, []);
  /** Where a range begins: the chat that was chosen, opened or reached with the arrows last. */
  const [start, setStart] = useState<string>();

  const chosen = useMemo(() => {
    if (!marked.size) return nothing;
    const there = new Set(known);
    return new Set([...marked].filter(id => there.has(id) || notLoaded.has(id)));
  }, [marked, known, notLoaded]);

  /** The chats of one row. */
  const toggle = useCallback((ids: readonly string[]) => {
    setStart(ids[0]);
    notAll();
    setMarked(before => new Set(ids.every(id => before.has(id)) ? difference([...before], ids) : [...before, ...ids]));
  }, [notAll]);

  const chooseUpTo = useCallback((ids: readonly string[], from?: string) => {
    const [first, last] = [order.indexOf(ids[0]), order.indexOf(ids.at(-1) ?? '')];
    if (first < 0) return;
    const begin = [start, from, ids[0]].map(chat => chat === undefined ? -1 : order.indexOf(chat)).find(place => place >= 0)!;
    setStart(order[begin]);
    notAll();
    setMarked(new Set(order.slice(Math.min(begin, first), Math.max(begin, last) + 1)));
  }, [order, start, notAll]);

  /** What the page knows is chosen at once, the rest as soon as the server has said it. */
  const chooseAll = useCallback(async (readAll: () => Promise<readonly string[]>) => {
    setMarked(new Set(known));
    setAll({});
    const mine = askedForAll.current += 1;
    const ids = await readAll();
    if (mine !== askedForAll.current) return;
    setAll(ids.length ? { count: ids.length } : undefined);
    if (!ids.length) return;
    setMarked(new Set(ids));
    setNotLoaded(new Set(difference(ids, known)));
  }, [known]);
  const begin = useCallback(() => setAsked(true), []);
  const end = useCallback(() => {
    setAsked(false);
    setMarked(nothing);
    notAll();
    setNotLoaded(nothing);
    setStart(undefined);
  }, [notAll]);
  useKeyChange(list, end);

  return { chosen, all, isChoosing: asked || chosen.size > 0, start, setStart, toggle, chooseUpTo, chooseAll, begin, end };
}

export type Choosing = ReturnType<typeof useChoosing>;
