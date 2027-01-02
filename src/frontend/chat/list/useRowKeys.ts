import { useEffect, useRef } from 'react';
import { chatsOf, headingOf } from './listEntries';
import type { ListLayout, PlacedRow } from './listLayout';
import type { RowAction } from './rowActions';
import type { Choosing } from './useChoosing';
import { isShortcut } from '@/frontend/utils/keyboard';

interface Options {
  layout: ListLayout;
  list: HTMLElement | null;
  scroller: HTMLElement | null;
  /** The row the Tab key comes to. */
  reachable?: string;
  /** Whether the focus is in the list or in something the list has opened. */
  hasFocus: React.RefObject<boolean>;
  showRow: (row: PlacedRow) => boolean;
  choosing: Choosing;
  /** Opens or closes a row: its helpers, or the chats it stands for. */
  openRow: (id: string, open: boolean) => void;
  openGroup: (heading: PlacedRow, open: boolean) => void;
  /** The new row to be reached, before it gets the focus. */
  onMove: (chatId: string) => void;
  onMenu: (chatId: string, anchor: HTMLElement) => void;
  actionsOf: (chatIds: readonly string[]) => ReadonlySet<RowAction>;
  onRename: (chatId: string) => void;
  onDelete: (chatIds: readonly string[]) => void;
  onChooseAll: () => void;
}

const steps: Record<string, (place: number, page: number, last: number, first: number) => number> = {
  ArrowDown: place => place + 1,
  ArrowUp: place => place - 1,
  PageDown: (place, page) => place + page,
  PageUp: (place, page) => place - page,
  Home: (_place, _page, _last, first) => first,
  End: (_place, _page, last) => last,
};

/** The row or heading around this element. */
export function rowAt(target: EventTarget): string | undefined {
  const row = (target as Element).closest<HTMLElement>('[data-chat], [data-heading]');
  return row?.dataset.chat ?? row?.dataset.heading;
}

function rowElement(list: HTMLElement | null, id: string): HTMLElement | null {
  const named = CSS.escape(id);
  return list?.querySelector<HTMLElement>(`:is([data-chat="${named}"], [data-heading="${named}"]) [data-row]`) ?? null;
}

/** The list with the keyboard: one stop for the Tab key, the arrows go through the rows. */
export function useRowKeys(options: Options) {
  const { layout, list, reachable, hasFocus, showRow, choosing } = options;
  /** A row that gets the focus as soon as it is drawn. */
  const wanted = useRef<string>(undefined);

  useEffect(() => {
    const isLost = hasFocus.current && document.activeElement === document.body;
    const goal = wanted.current ?? (isLost ? reachable : undefined);
    wanted.current = undefined;
    if (goal !== undefined) rowElement(list, goal)?.focus({ preventScroll: true });
  });

  const goTo = (row: PlacedRow | undefined) => {
    if (!row) return;
    showRow(row);
    const element = rowElement(list, row.id);
    if (element) element.focus({ preventScroll: true });
    else {
      wanted.current = row.id;
      options.onMove(row.id);
    }
  };
  const moveTo = (row: PlacedRow | undefined) => {
    goTo(row);
    choosing.setStart(row && chatsOf(row)[0]);
  };

  return (event: React.KeyboardEvent) => {
    const target = event.target as HTMLElement;
    const row = layout.byId.get(rowAt(target) ?? '');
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
      const place = Math.min(rows.length - 1, Math.max(0, step(row.place, page, rows.length - 1, Math.max(0, rows.findIndex(({ heading }) => !heading)))));
      takes(() => {
        if (!event.shiftKey) moveTo(rows[place]);
        else {
          goTo(rows[place]);
          if (!rows[place].helper) choosing.chooseUpTo(chatsOf(rows[place]), chatsOf(row)[0]);
        }
      });
    } else if (row.heading && (event.key === 'ArrowRight' || event.key === 'ArrowLeft')) {
      takes(() => options.openGroup(row, event.key === 'ArrowRight'));
    } else if (event.key === 'ArrowRight' && row.twoLines) {
      takes(() => options.openRow(row.id, true));
    } else if (event.key === 'ArrowLeft') {
      const below = rows[row.place + 1];
      const isOpen = below?.helper?.parent === row.id || below?.runOf === row.id;
      const above = row.helper?.parent ?? row.runOf ?? headingOf(layout.groups[row.group].group.key);
      takes(() => isOpen ? options.openRow(row.id, false) : moveTo(layout.byId.get(above)));
    } else if (event.key === ' ' && target.matches('[data-row]') && !row.helper && chatsOf(row).length) {
      takes(() => choosing.toggle(chatsOf(row)));
    } else if (isShortcut(event.nativeEvent, 'a')) {
      takes(options.onChooseAll);
    } else if (event.key === 'Escape' && choosing.isChoosing) {
      takes(choosing.end);
    } else if ((event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey)) && chatsOf(row).length) {
      const button = list?.querySelector<HTMLElement>(`[data-chat="${CSS.escape(row.id)}"] [data-part="more"]`);
      takes(() => options.onMenu(row.id, button ?? target));
    } else if (event.key === 'F2' && options.actionsOf(chatsOf(row)).has('rename')) {
      takes(() => options.onRename(row.id));
    } else if (!event.repeat && (event.key === 'Delete' || (event.key === 'Backspace' && event.metaKey))) {
      const own = chatsOf(row);
      const ids = own.some(id => choosing.chosen.has(id)) ? [...choosing.chosen] : own;
      if (options.actionsOf(ids).has('delete')) takes(() => options.onDelete(ids));
    }
  };
}
