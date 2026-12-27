import { useId, useLayoutEffect, useSyncExternalStore, type ReactNode } from 'react';

export interface UndoToastItem {
  id: string;
  /** What was done, with the name when it is about one thing. */
  message: string;
  /** What else is to know. */
  more?: ReactNode;
  /** What takes longer answers once it is over: `false` when something did not come back. */
  onUndo: (id: string) => void | Promise<boolean | void>;
  /** Its time begins once this is over. */
  isUnderWay?: boolean;
  /** Undo was chosen, and goes on. */
  isComingBack?: boolean;
}

export interface UndoToastProps {
  items: UndoToastItem[];
  onDismiss: (id: string) => void;
  /** For what is only done once Undo is gone: it goes after its time also while nobody does anything. */
  endsByItself?: boolean;
}

export interface UndoOffer extends UndoToastItem, Required<Omit<UndoToastProps, 'items'>> {
  /** The part of the page that offers it. */
  owner: string;
  at: number;
}

let owners: readonly string[] = [];
/** What can be undone on the whole page, the newest at the end. */
let pile: readonly UndoOffer[] = [];
const nothing: readonly UndoOffer[] = [];
const watchers = new Set<() => void>();

const tellAll = () => watchers.forEach(tell => tell());

function watch(tell: () => void) {
  watchers.add(tell);
  return () => { watchers.delete(tell); };
}

function offer(owner: string, items: readonly Omit<UndoOffer, 'owner' | 'at'>[]) {
  const before = new Map(pile.filter(known => known.owner === owner).map(known => [known.id, known]));
  if (!before.size && !items.length) return;
  const now = new Map(items.map(item => [item.id, { ...item, owner, at: before.get(item.id)?.at ?? Date.now() }]));
  pile = [
    ...pile.flatMap(known => known.owner === owner ? now.get(known.id) ?? [] : [known]),
    ...[...now.values()].filter(({ id }) => !before.has(id)),
  ];
  tellAll();
}

/** Puts what one part of the page offers on the pile. Answers whether this part shows the pile: the first one shows it for all. */
export function useOffers({ items, onDismiss, endsByItself = false }: UndoToastProps): boolean {
  const owner = useId();
  useLayoutEffect(() => {
    owners = [...owners, owner];
    tellAll();
    return () => {
      owners = owners.filter(other => other !== owner);
      pile = pile.filter(known => known.owner !== owner);
      tellAll();
    };
  }, [owner]);
  useLayoutEffect(() => offer(owner, items.map(item => ({ ...item, onDismiss, endsByItself }))));
  return useSyncExternalStore(watch, () => owners[0] === owner, () => false);
}

export const useUndoPile = () => useSyncExternalStore(watch, () => pile, () => nothing);

/** What Undo is about now. */
export const newestOffer = () => pile.findLast(({ isComingBack }) => !isComingBack);
