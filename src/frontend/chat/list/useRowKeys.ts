import { useEffect, useRef } from 'react';
import type { ListLayout, PlacedRow } from './listLayout';
import type { Choosing } from './useChoosing';

interface Options {
  layout: ListLayout;
  list: HTMLElement | null;
  scroller: HTMLElement | null;
  /** The row the Tab key comes to. */
  reachable?: string;
  /** The row that had the focus is gone. */
  isLost: boolean;
  /** The chat whose name is changed in its row. When that ends its row has the focus again. */
  renaming?: string;
  showRow: (row: PlacedRow) => void;
  choosing: Choosing;
  toggleHelpers: (chatId: string, open: boolean) => void;
  /** The new row to be reached, before it gets the focus. */
  onMove: (chatId: string) => void;
  onRename: (chatId: string) => void;
  onDelete: (chatIds: readonly string[]) => void;
  onChooseAll: () => void;
}

const steps: Record<string, (place: number, page: number, last: number) => number> = {
  ArrowDown: place => place + 1,
  ArrowUp: place => place - 1,
  PageDown: (place, page) => place + page,
  PageUp: (place, page) => place - page,
  Home: () => 0,
  End: (_place, _page, last) => last,
};

function rowElement(list: HTMLElement | null, chatId: string): HTMLElement | null {
  return list?.querySelector<HTMLElement>(`[data-chat="${CSS.escape(chatId)}"] a`) ?? null;
}

/** The list with the keyboard: one stop for the Tab key, the arrows go through the rows. */
export function useRowKeys(options: Options) {
  const { layout, list, reachable, isLost, renaming, showRow, choosing } = options;
  const wanted = useRef<string>(undefined);

  useEffect(() => {
    const goal = wanted.current ?? (isLost && document.activeElement === document.body ? reachable : undefined);
    const element = goal === undefined ? null : rowElement(list, goal);
    if (!element) return;
    wanted.current = undefined;
    element.focus({ preventScroll: true });
  });

  useEffect(() => {
    if (renaming === undefined) return undefined;
    return () => {
      if (document.activeElement === document.body) rowElement(list, renaming)?.focus({ preventScroll: true });
    };
  }, [renaming, list]);

  const goTo = (row: PlacedRow | undefined) => {
    if (!row) return;
    wanted.current = row.id;
    showRow(row);
    options.onMove(row.id);
  };

  return (event: React.KeyboardEvent) => {
    const target = event.target as HTMLElement;
    const row = layout.byId.get(target.closest<HTMLElement>('[data-chat]')?.dataset.chat ?? '');
    if (!row || event.defaultPrevented || event.altKey) return;
    const { rows } = layout;
    const step = steps[event.key];
    const takes = (act: () => void) => {
      event.preventDefault();
      event.stopPropagation();
      act();
    };

    if (step) {
      const page = Math.max(1, Math.floor((options.scroller?.clientHeight ?? 0) / row.height) - 1);
      const place = Math.min(rows.length - 1, Math.max(0, step(row.place, page, rows.length - 1)));
      takes(() => {
        goTo(rows[place]);
        if (event.shiftKey && !rows[place].helper) choosing.chooseUpTo(rows[place].id, row.id);
      });
    } else if (event.key === 'ArrowRight' && row.twoLines) {
      takes(() => options.toggleHelpers(row.id, true));
    } else if (event.key === 'ArrowLeft') {
      takes(() => row.helper ? goTo(layout.byId.get(row.helper.parent)) : options.toggleHelpers(row.id, false));
    } else if (event.key === ' ' && target.matches('a') && !row.helper) {
      takes(() => choosing.toggle(row.id));
    } else if (event.key.toLowerCase() === 'a' && (event.ctrlKey || event.metaKey)) {
      takes(options.onChooseAll);
    } else if (event.key === 'Escape' && choosing.isChoosing) {
      takes(choosing.end);
    } else if (event.key === 'F2' && !row.helper) {
      takes(() => options.onRename(row.id));
    } else if (event.key === 'Delete' && !row.helper) {
      takes(() => options.onDelete(choosing.chosen.has(row.id) ? [...choosing.chosen] : [row.id]));
    }
  };
}
