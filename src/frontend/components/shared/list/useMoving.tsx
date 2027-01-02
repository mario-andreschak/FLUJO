"use client";

import { useState } from 'react';
import type { PopoverProps } from '@mui/material';
import { v4 as uuid } from 'uuid';
import { useIsLookOnly } from '@/frontend/access/LookOnly';
import { UndoToast, type MoreMenuItem, type UndoToastItem } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import FolderAssignMenu from '../FolderAssignMenu';
import FolderName from '../FolderName';
import { FOLDERS } from './lens';
import { stepOf, type Move } from './moves';
import PlaceSheet from './PlaceSheet';
import type { ListView } from './useListView';

export interface MovingProps<Item> {
  view: ListView<Item>;
  folders: readonly string[];
  /** Another place or another folder. Missing where nothing can be moved. Answers how to take it back. */
  onMove?: (move: Move) => (() => void) | void;
  /** Things that are not finished yet have no place of their own. */
  canMove?: (item: Item) => boolean;
}

/** Everything that puts things of a list elsewhere, with the windows it needs. Each way offers Undo, except a single step. */
export function useMoving<Item>({ view, folders, onMove, canMove = () => true }: MovingProps<Item>) {
  const { t, tp } = useI18n();
  const isLookOnly = useIsLookOnly();
  const { items: all, lens, sections, firstId, canReorder, canFile } = view;
  const { idOf, nameOf, folderOf } = lens;
  const [folderFor, setFolderFor] = useState<{ place: PopoverProps['anchorEl']; items: readonly Item[] }>();
  const [placing, setPlacing] = useState<readonly Item[]>();
  const [naming, setNaming] = useState<{ ids: readonly string[]; folder?: string }>();
  const [undos, setUndos] = useState<readonly UndoToastItem[]>([]);
  const dismiss = (id: string) => setUndos(shown => shown.filter(undo => undo.id !== id));

  const saidOf = ({ ids, folder }: Move) => {
    const moved = all.filter(item => ids.includes(idOf(item)));
    const values = { name: moved.length === 1 ? nameOf(moved[0]) : tp('ui.list.chosen', ids.length), folder: folder ?? '' };
    return folder && moved.some(item => folderOf(item) !== folder) ? t('ui.list.movedInto', values) : t('ui.list.moved', values);
  };
  const move = isLookOnly || !onMove ? undefined : (wanted: Move, isStep = false) => {
    const message = saidOf(wanted);
    const undo = onMove(wanted);
    if (wanted.folder && !canFile) view.setGroup(FOLDERS);
    if (!undo || isStep) return;
    const id = uuid();
    setUndos(shown => [...shown, { id, message, onUndo: () => { dismiss(id); undo(); } }]);
  };
  const canAllMove = (items: readonly Item[]) => move !== undefined && items.length > 0 && items.every(canMove);
  const step = (item: Item, direction: -1 | 1) => canReorder && canAllMove([item]) ? stepOf(sections, idOf(item), direction, lens, firstId) : undefined;

  /** `place` is where the folders open when it was not a button that asked for them. */
  const entriesOf = (items: readonly Item[], place?: PopoverProps['anchorEl']): MoreMenuItem[] => {
    if (!canAllMove(items)) return [];
    const [up, down] = items.length === 1 ? [step(items[0], -1), step(items[0], 1)] : [];
    return [
      ...(up ? [{ key: 'up', label: t('ui.list.up'), onSelect: () => move?.(up, true) }] : []),
      ...(down ? [{ key: 'down', label: t('ui.list.down'), onSelect: () => move?.(down, true) }] : []),
      ...(canReorder && all.length > items.length + 1 ? [{ key: 'place', label: t('ui.list.place'), onSelect: () => setPlacing(items) }] : []),
      { key: 'folder', label: t('ui.list.folder'), onSelect: button => setFolderFor({ place: button ?? place, items }) },
    ];
  };

  const foldersNow = new Set(folderFor?.items.map(folderOf));
  const windows = (
    <>
      <FolderAssignMenu
        anchorEl={folderFor?.place}
        open={folderFor !== undefined}
        currentFolder={foldersNow.size === 1 ? [...foldersNow][0] || undefined : undefined}
        folders={[...folders]}
        onClose={() => setFolderFor(undefined)}
        onAssign={folder => move?.({ ids: folderFor?.items.map(idOf) ?? [], folder: folder ?? '' })}
      />
      {placing && (
        <PlaceSheet
          items={placing}
          all={sections.length ? [...new Set([...view.shown, ...all])] : all}
          lens={lens}
          onPlace={target => {
            setPlacing(undefined);
            move?.({ ids: placing.map(idOf), folder: folderOf(target), near: { id: idOf(target), side: 'below' } });
          }}
          onClose={() => setPlacing(undefined)}
        />
      )}
      {naming && <FolderName name={naming.folder} onName={folder => move?.({ ids: naming.ids, folder })} onClose={() => setNaming(undefined)} />}
      <UndoToast items={[...undos]} onDismiss={dismiss} />
    </>
  );
  return { move, step, entriesOf, nameFolder: setNaming, windows };
}
