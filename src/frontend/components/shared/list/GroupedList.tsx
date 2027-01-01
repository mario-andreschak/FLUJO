"use client";

import { useMemo, useRef, useState, type DragEvent, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react';
import { Box, ButtonBase, Stack, Typography, type PopoverProps } from '@mui/material';
import CreateNewFolderOutlined from '@mui/icons-material/CreateNewFolderOutlined';
import DragIndicatorRounded from '@mui/icons-material/DragIndicatorRounded';
import ExpandMoreRounded from '@mui/icons-material/ExpandMoreRounded';
import FolderOffOutlined from '@mui/icons-material/FolderOffOutlined';
import FolderOutlined from '@mui/icons-material/FolderOutlined';
import { useIsLookOnly } from '@/frontend/access/LookOnly';
import { ChosenBar, inMoreMenuOrder, LongList, MenuAt, MoreMenu, PickRow, placeAt, QuietButton, useOffered, type MoreMenuItem } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useFocusRow } from '@/frontend/hooks/useFocusRow';
import { fieldOf, isShortcut } from '@/frontend/utils/keyboard';
import FolderAssignMenu from '../FolderAssignMenu';
import FolderName from '../FolderName';
import { FOLDERS, type Section } from './lens';
import ListTools from './ListTools';
import { moveTo, stepOf, type Move } from './moves';
import PlaceSheet from './PlaceSheet';
import type { Choosing } from './useChoosing';
import type { ListView } from './useListView';

export interface RowParts {
  isOpen: boolean;
  /** Set while several are chosen: a click chooses instead of opening. */
  isChosen?: boolean;
  onSelect: () => void;
}

export interface GroupedListProps<Item> {
  view: ListView<Item>;
  choosing: Choosing;
  openId?: string;
  /** The row that gets the focus as soon as it is there. */
  focusId?: string;
  onFocused?: () => void;
  folders: readonly string[];
  /** Another place or another folder. Missing where nothing can be moved. */
  onMove?: (move: Move) => void;
  /** Things that are not finished yet have no place of their own. */
  canMove?: (item: Item) => boolean;
  /** What can be done with one, or with all chosen ones. The list adds their place and folder by itself. */
  menuOf: (items: readonly Item[]) => MoreMenuItem[];
  /** What can be done with the whole list. */
  more: MoreMenuItem[];
  /** Said once above all rows. */
  above?: ReactNode;
  /** Said where it is done with all chosen ones. */
  aboutChosen?: (items: readonly Item[]) => ReactNode;
  /** What is said when there is nothing to show although nothing was searched for. */
  nothing?: string;
  children: (item: Item, row: RowParts) => ReactNode;
}

type Line<Item> = { section: Section<Item>; item?: Item; index: number; isLast: boolean };

const HEAD = 'head';
const DROPPED_HERE = { outline: '2px solid', outlineColor: 'primary.main', outlineOffset: -2 } as const;
const DROP_LINE = { content: '""', position: 'absolute', zIndex: 1, left: 8, right: 8, height: 3, borderRadius: 1, bgcolor: 'primary.main' } as const;

const isInLowerHalf = ({ clientY, currentTarget }: DragEvent<HTMLElement>) => {
  const { top, height } = currentTarget.getBoundingClientRect();
  return clientY >= top + height / 2;
};

/** Shows where something would land without drawing the rows again. */
function useDropMark() {
  const marked = useRef<HTMLElement>(undefined);
  return (element?: HTMLElement | null, side = '') => {
    if (marked.current === element && element?.dataset.drop === side) return;
    if (marked.current) delete marked.current.dataset.drop;
    marked.current = element ?? undefined;
    if (element) element.dataset.drop = side;
  };
}

function DropPlace({ icon, label, onOver, onDrop }: { icon: ReactNode; label: string; onOver: (event: DragEvent<HTMLElement>) => void; onDrop: () => void }) {
  return (
    <Stack
      direction="row"
      spacing={1}
      onDragOver={onOver}
      onDrop={event => { event.preventDefault(); onDrop(); }}
      sx={{ flex: '1 1 140px', alignItems: 'center', justifyContent: 'center', px: 1.5, py: 1.5, border: 1, borderStyle: 'dashed', borderColor: 'text.secondary', borderRadius: 1, '&[data-drop]': { ...DROPPED_HERE, bgcolor: 'action.selected' } }}
    >
      {icon}<span>{label}</span>
    </Stack>
  );
}

/**
 * A list in its folders. Each folder is a box of its own that opens and closes. Rows are dragged by their handle or any
 * other part, one or all chosen ones together; Alt and an arrow key do the same without a mouse, and so does the menu of
 * the right button.
 */
export default function GroupedList<Item>({ view, choosing, openId, focusId, onFocused = () => undefined, folders, onMove, canMove = () => true, menuOf, more, above, aboutChosen, nothing, children }: GroupedListProps<Item>) {
  const { t, tp, formatNumber } = useI18n();
  const isLookOnly = useIsLookOnly();
  const { items: all, lens, sections, isClosed, firstId, canReorder, canFile } = view;
  const { idOf, nameOf, folderOf } = lens;
  const move = isLookOnly || !onMove ? undefined : (wanted: Move) => {
    onMove(wanted);
    if (wanted.folder && !canFile) view.setGroup(FOLDERS);
  };
  const list = useRef<HTMLDivElement>(null);
  const picture = useRef<HTMLDivElement>(null);
  const dragged = useRef<Item[]>([]);
  const mark = useDropMark();
  const [inHand, setInHand] = useState<readonly Item[]>([]);
  const [menu, setMenu] = useState<{ place: PopoverProps['anchorEl']; items: readonly Item[] }>();
  const [folderFor, setFolderFor] = useState<{ place: PopoverProps['anchorEl']; items: readonly Item[] }>();
  const [placing, setPlacing] = useState<readonly Item[]>();
  const [naming, setNaming] = useState<{ ids: readonly string[]; folder?: string }>();
  useFocusRow(list, { attribute: 'data-row-id', focusId, onFocused, shown: sections });

  const lines = sections.flatMap((section): Line<Item>[] => [
    ...(section.title === undefined ? [] : [{ section, index: 0, isLast: isClosed(section) }]),
    ...(isClosed(section) ? [] : section.items.map((item, index) => ({ section, item, index, isLast: index === section.items.length - 1 }))),
  ]);
  const chosen = all.filter(item => choosing.chosen?.has(idOf(item)));
  const chosenOr = (item: Item): Item[] => chosen.includes(item) ? chosen : [item];
  const isDraggable = (item: Item) => move !== undefined && (canReorder || canFile) && canMove(item);

  const rowWith = (id: string) => [...list.current?.querySelectorAll<HTMLElement>('[data-row-id]') ?? []].find(row => row.dataset.rowId === id);
  const end = () => { dragged.current = []; mark(); setInHand([]); };
  /** What a drop here does. Nothing where things cannot go. */
  const landing = (section: Section<Item>, index?: number): Move | undefined => {
    const items = dragged.current;
    if (items.length === 0) return undefined;
    const isInside = items.every(item => section.items.includes(item));
    if (section.folder === undefined && section.title !== undefined && !isInside) return undefined;
    if (canReorder && index !== undefined) return moveTo(section, index, items, lens, firstId);
    return section.folder === undefined || isInside ? undefined : { ids: items.map(idOf), folder: section.folder };
  };
  const over = (section: Section<Item>, index?: number) => (event: DragEvent<HTMLElement>) => {
    const landed = landing(section, index === undefined ? undefined : index + Number(isInLowerHalf(event)));
    if (!landed) { mark(); return; }
    event.preventDefault();
    const box = event.currentTarget.closest('ul')?.querySelector<HTMLElement>(`[data-section="${sections.indexOf(section)}"]`);
    if (landed.near) mark(rowWith(landed.near.id), landed.near.side);
    else mark(box ?? event.currentTarget, 'into');
  };
  const drop = (section: Section<Item>, index?: number) => (event: DragEvent<HTMLElement>) => {
    const landed = landing(section, index === undefined ? undefined : index + Number(isInLowerHalf(event)));
    if (landed) { event.preventDefault(); move?.(landed); }
    end();
  };
  const pickUp = (item: Item) => (event: DragEvent<HTMLElement>) => {
    const items = chosenOr(item).filter(canMove);
    dragged.current = items;
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('text/plain', items.map(nameOf).join('\n'));
    if (picture.current) {
      picture.current.textContent = items.length > 1 ? tp('ui.list.chosen', items.length) : nameOf(item);
      event.dataTransfer.setDragImage?.(picture.current, -8, 16);
    }
    // A browser ends a drag when its page changes while it begins.
    setTimeout(() => setInHand(dragged.current));
  };

  const step = (id: string, direction: -1 | 1) => canReorder ? stepOf(sections, id, direction, lens, firstId) : undefined;
  const entries = (items: readonly Item[]): MoreMenuItem[] => {
    const ids = items.map(idOf);
    const canAllMove = move !== undefined && items.length > 0 && items.every(canMove);
    const [up, down] = canAllMove && ids.length === 1 ? [step(ids[0], -1), step(ids[0], 1)] : [];
    return [
      ...menuOf(items),
      ...(up ? [{ key: 'up', label: t('ui.list.up'), onSelect: () => move?.(up) }] : []),
      ...(down ? [{ key: 'down', label: t('ui.list.down'), onSelect: () => move?.(down) }] : []),
      ...(canAllMove && canReorder && all.length > ids.length + 1 ? [{ key: 'place', label: t('ui.list.place'), onSelect: () => setPlacing(items) }] : []),
      ...(canAllMove ? [{ key: 'folder', label: t('ui.list.folder'), onSelect: (button?: HTMLElement) => setFolderFor({ place: button ?? menu?.place, items }) }] : []),
      ...(choosing.chosen || !ids.every(choosing.canChoose) ? [] : [{ key: 'several', label: t('ui.list.chooseSeveral'), onSelect: () => choosing.start(ids) }]),
    ];
  };
  const offered = useOffered(inMoreMenuOrder(entries(chosen))).filter(({ why }) => why === undefined);
  const folderEntries = (folder: string): MoreMenuItem[] => [
    { key: 'choose', label: t('ui.list.folder.choose'), onSelect: () => choosing.start(view.idsIn(folder)) },
    ...(move ? [
      { key: 'rename', label: t('ui.list.folder.rename'), onSelect: () => setNaming({ ids: view.idsIn(folder), folder }) },
      { key: 'dissolve', label: t('ui.list.folder.dissolve'), onSelect: () => move({ ids: view.idsIn(folder), folder: '' }) },
    ] : []),
  ];

  const head = (section: Section<Item>, isLast: boolean) => {
    const isShut = isClosed(section);
    return (
      <Box
        data-section={sections.indexOf(section)}
        onDragOver={over(section)}
        onDrop={drop(section)}
        sx={{
          display: 'flex', alignItems: 'center', minWidth: 0, mt: 1.5, pr: 0.5, bgcolor: 'action.hover', border: 1, borderColor: 'divider',
          borderTopLeftRadius: 8, borderTopRightRadius: 8, ...(isLast ? { borderBottomLeftRadius: 8, borderBottomRightRadius: 8 } : {}), '&[data-drop]': DROPPED_HERE,
        }}
      >
        <Typography component="h2" variant="body2" sx={{ flex: 1, minWidth: 0 }}>
          <ButtonBase
            aria-expanded={!isShut}
            disabled={view.isNarrowed}
            onClick={() => view.openOrClose(section)}
            sx={{ width: '100%', justifyContent: 'flex-start', gap: 1, px: 1, py: 1, font: 'inherit', fontWeight: 570, textAlign: 'left', borderRadius: 1 }}
          >
            <ExpandMoreRounded fontSize="small" sx={{ flexShrink: 0, color: 'text.secondary', transform: isShut ? 'rotate(-90deg)' : undefined }} />
            {section.folder !== undefined && <FolderOutlined fontSize="small" sx={{ flexShrink: 0, color: 'primary.main' }} />}
            <Box component="span" sx={{ minWidth: 0, overflowWrap: 'anywhere' }}>{section.title}</Box>
            <Typography component="span" variant="body2" color="textSecondary">{formatNumber(section.items.length)}</Typography>
          </ButtonBase>
        </Typography>
        {section.folder && <MoreMenu label={t('ui.list.moreFor', { name: section.folder })} items={folderEntries(section.folder)} />}
      </Box>
    );
  };

  const row = ({ section, index, isLast }: Line<Item>, item: Item) => {
    const id = idOf(item);
    const isFramed = section.title !== undefined;
    const canDrag = isDraggable(item);
    return (
      <Box
        data-row-id={id}
        draggable={canDrag}
        onDragStart={pickUp(item)}
        onDragEnd={end}
        onDragOver={over(section, index)}
        onDrop={drop(section, index)}
        onMouseDown={(event: MouseEvent) => { if (event.shiftKey) event.preventDefault(); }}
        onContextMenu={(event: MouseEvent) => {
          event.preventDefault();
          setMenu({ place: placeAt(event), items: chosenOr(item) });
        }}
        onKeyDown={(event: KeyboardEvent) => {
          if (!event.altKey || (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') || !canDrag) return;
          event.preventDefault();
          const next = step(id, event.key === 'ArrowUp' ? -1 : 1);
          if (next) move?.(next);
        }}
        sx={{
          position: 'relative', display: 'flex', alignItems: 'center', minWidth: 0,
          ...(isFramed ? { borderLeft: 1, borderRight: 1, borderColor: 'divider', px: 0.5, pt: index === 0 ? 0.5 : 0 } : {}),
          ...(isFramed && isLast ? { borderBottom: 1, borderBottomColor: 'divider', borderBottomLeftRadius: 8, borderBottomRightRadius: 8, pb: 0.5 } : {}),
          '&[data-drop="above"]::after': { ...DROP_LINE, top: -2 },
          '&[data-drop="below"]::after': { ...DROP_LINE, bottom: -2 },
          '&[data-drop="into"]': DROPPED_HERE,
          '&:hover > [data-handle]': { color: 'text.secondary' },
        }}
      >
        {canDrag && <Box data-handle aria-hidden="true" sx={{ display: 'flex', flexShrink: 0, width: 20, mr: -0.5, color: 'text.disabled', cursor: 'grab' }}><DragIndicatorRounded fontSize="small" /></Box>}
        <Box sx={{ flex: 1, minWidth: 0 }}>
          <PickRow value={how => choosing.click(id, how)}>
            {children(item, { isOpen: id === openId, isChosen: choosing.canChoose(id) ? choosing.chosen?.has(id) : undefined, onSelect: () => choosing.click(id) })}
          </PickRow>
        </Box>
      </Box>
    );
  };

  const wasFiled = inHand.some(item => folderOf(item));
  const zone = (folder: string) => ({
    onOver: (event: DragEvent<HTMLElement>) => { event.preventDefault(); mark(event.currentTarget, 'into'); },
    onDrop: () => {
      const ids = dragged.current.map(idOf);
      end();
      if (folder) setNaming({ ids });
      else move?.({ ids, folder: '' });
    },
  });
  const menuName = menu?.items.length === 1 ? t('ui.list.moreFor', { name: nameOf(menu.items[0]) }) : t('ui.list.chosenBar');
  const folderNow = new Set(folderFor?.items.map(folderOf));

  return (
    <Box
      ref={list}
      onKeyDown={event => {
        if (!isShortcut(event.nativeEvent, 'a') || fieldOf(event.target)) return;
        event.preventDefault();
        choosing.all();
      }}
    >
      <ListTools view={view} more={[...(all.some(item => choosing.canChoose(idOf(item))) ? [{ key: 'several', label: t('ui.list.chooseSeveral'), onSelect: () => choosing.start() }] : []), ...more]} />
      {sections.length > 0 && above}
      {sections.length === 0 && (
        <Stack sx={{ alignItems: 'flex-start', px: 2, py: 3 }}>
          <Typography color="textSecondary">{view.isNarrowed ? t('ui.list.nothingFound') : nothing}</Typography>
          {view.pickedCount > 0 && <QuietButton onClick={view.clear} sx={{ ml: -1.5 }}>{t('ui.list.filter.clear')}</QuietButton>}
        </Stack>
      )}
      <LongList
        main
        isJoined
        items={lines}
        itemKey={line => line.item ? idOf(line.item) : `${HEAD}:${line.section.key}`}
        atLeast={lines.findIndex(({ item }) => item && idOf(item) === openId)}
      >
        {line => line.item ? row(line, line.item) : head(line.section, line.isLast)}
      </LongList>
      {inHand.length > 0 && canFile && (
        <Stack direction="row" useFlexGap spacing={1} sx={{ position: 'sticky', bottom: 0, zIndex: 2, flexWrap: 'wrap', py: 1, bgcolor: 'background.default' }}>
          <DropPlace icon={<CreateNewFolderOutlined fontSize="small" />} label={t('ui.list.folder.new')} {...zone('new')} />
          {wasFiled && <DropPlace icon={<FolderOffOutlined fontSize="small" />} label={t('ui.list.noFolder')} {...zone('')} />}
        </Stack>
      )}
      {choosing.chosen && (
        <ChosenBar count={chosen.length} onAll={choosing.areAllChosen ? undefined : choosing.all} onDone={choosing.end}>
          {aboutChosen?.(chosen)}
          {offered.map(({ key, label, href, onSelect }) => (
            <QuietButton
              key={key}
              {...(href ? { href } : {})}
              onClick={event => {
                onSelect?.(event.currentTarget);
                if (key === 'delete') choosing.end();
              }}
            >
              {label}
            </QuietButton>
          ))}
        </ChosenBar>
      )}
      <Box ref={picture} aria-hidden="true" sx={{ position: 'absolute', left: -9999, top: 0, maxWidth: 260, px: 1.5, py: 1, borderRadius: 1, bgcolor: 'primary.main', color: 'primary.contrastText', overflow: 'hidden', whiteSpace: 'nowrap', textOverflow: 'ellipsis' }} />
      <MenuAt label={menuName} items={menu ? entries(menu.items) : []} place={menu?.place} onClose={() => setMenu(undefined)} />
      <FolderAssignMenu
        anchorEl={folderFor?.place}
        open={folderFor !== undefined}
        currentFolder={folderNow.size === 1 ? [...folderNow][0] || undefined : undefined}
        folders={[...folders]}
        onClose={() => setFolderFor(undefined)}
        onAssign={folder => move?.({ ids: folderFor?.items.map(idOf) ?? [], folder: folder ?? '' })}
      />
      {placing && (
        <PlaceSheet
          items={placing}
          all={all}
          lens={lens}
          onPlace={target => {
            setPlacing(undefined);
            move?.({ ids: placing.map(idOf), folder: folderOf(target), near: { id: idOf(target), side: 'below' } });
          }}
          onClose={() => setPlacing(undefined)}
        />
      )}
      {naming && <FolderName name={naming.folder} onName={folder => move?.({ ids: naming.ids, folder })} onClose={() => setNaming(undefined)} />}
    </Box>
  );
}
