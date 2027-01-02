import { useEffect, useRef, useState } from 'react';

/** `toggle` is a click with Ctrl or Command, `range` one with Shift. */
export type Pick = 'toggle' | 'range';

/** Several chosen rows of a list, by Ctrl or Shift and a click as in a folder of the computer, or one after the other. */
export function useChoosing({ shown: all, openId, onOpen, canChoose = () => true }: {
  /** Ids in the order they stand in the list. */
  shown: readonly string[];
  /** The open one. A first click with Ctrl takes it along when the person opened it, not when it was simply the first. */
  openId?: string;
  onOpen: (id: string) => void;
  /** Left out where all can be chosen. The others are only opened. */
  canChoose?: (id: string) => boolean;
}) {
  const shown = all.filter(canChoose);
  const [chosen, setChosen] = useState<ReadonlySet<string>>();
  const from = useRef<string>(undefined);

  const end = () => { from.current = undefined; setChosen(undefined); };
  const isChoosing = chosen !== undefined;
  useEffect(() => {
    if (!isChoosing) return undefined;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented) setChosen(undefined);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [isChoosing]);

  const toggle = (id: string) => {
    const next = new Set(chosen ?? (openId !== undefined && openId === from.current && openId !== id && shown.includes(openId) ? [openId] : []));
    if (!next.delete(id)) next.add(id);
    from.current = id;
    setChosen(next);
  };
  const range = (id: string) => {
    const start = [from.current, openId, shown[0]].find(one => one !== undefined && shown.includes(one)) ?? id;
    const [first, last] = [shown.indexOf(start), shown.indexOf(id)].sort((a, b) => a - b);
    from.current = start;
    setChosen(new Set([...chosen ?? [], ...shown.slice(first, last + 1)]));
  };

  return {
    /** Missing while the person does not choose. */
    chosen,
    start: (ids: readonly string[] = []) => setChosen(new Set([...chosen ?? [], ...ids])),
    all: () => setChosen(new Set([...chosen ?? [], ...shown])),
    areAllChosen: chosen !== undefined && shown.every(id => chosen.has(id)),
    canChoose,
    click: (id: string, how?: Pick) => {
      if (!canChoose(id)) onOpen(id);
      else if (how === 'range') range(id);
      else if (how === 'toggle' || chosen) toggle(id);
      else { from.current = id; onOpen(id); }
    },
    end,
  };
}

export type Choosing = ReturnType<typeof useChoosing>;
