import { useCallback, useMemo, useState } from 'react';

const nothing: ReadonlySet<string> = new Set();

/** Several chats at once. `order` are the chats of the list as they are shown. */
export function useChoosing(order: readonly string[]) {
  const [marked, setMarked] = useState(nothing);
  const [asked, setAsked] = useState(false);
  /** Where a range begins: the chat that was chosen, opened or reached with the arrows last. */
  const [start, setStart] = useState<string>();

  const chosen = useMemo(() => {
    if (!marked.size) return nothing;
    const known = new Set(order);
    return new Set([...marked].filter(id => known.has(id)));
  }, [marked, order]);

  const toggle = useCallback((id: string) => {
    setStart(id);
    setMarked(before => {
      const next = new Set(before);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  }, []);

  const chooseUpTo = useCallback((id: string, from?: string) => {
    const end = order.indexOf(id);
    if (end < 0) return;
    const begin = [start, from, id].map(chat => chat === undefined ? -1 : order.indexOf(chat)).find(place => place >= 0)!;
    setStart(order[begin]);
    setMarked(new Set(order.slice(Math.min(begin, end), Math.max(begin, end) + 1)));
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
