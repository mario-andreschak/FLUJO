'use client';

import { useSyncExternalStore, type CSSProperties, type KeyboardEvent, type PointerEvent } from 'react';
import { IconButton, Tooltip } from '@mui/material';
import CloseRounded from '@mui/icons-material/CloseRounded';
import DragIndicatorRounded from '@mui/icons-material/DragIndicatorRounded';
import ExpandLessRounded from '@mui/icons-material/ExpandLessRounded';
import ExpandMoreRounded from '@mui/icons-material/ExpandMoreRounded';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useInterval } from '@/frontend/hooks/timing';
import { useIsSmallWindow } from '@/frontend/hooks/useIsSmallWindow';
import { ChatOfView } from './ChatOfView';
import { PhoneRow } from './PhoneViews';
import { PointerDragShield, ResizeHandles, resizeFloatingRect, usePointerDrag } from './pulling';
import { closeByHand, viewsOnPhone } from './sides';
import { StandingView } from './StandingView';
import { useAppViews } from './useAppViews';
import { useViewName } from './useViewName';
import type { AppView, WindowOfView } from './views';
import styles from './views.module.css';
import { inSight, LEAST, placeWindow, raise } from './windowPlace';

const KEY_STEP = 24;

const watchRoom = (tell: () => void) => {
  window.addEventListener('resize', tell);
  return () => window.removeEventListener('resize', tell);
};
const useWidth = () => useSyncExternalStore(watchRoom, () => window.innerWidth, () => Infinity);
const useHeight = () => useSyncExternalStore(watchRoom, () => window.innerHeight, () => Infinity);

/** How far an arrow key moves something. */
const stepOf = ({ key }: KeyboardEvent): { x: number; y: number } | undefined => ({
  ArrowLeft: { x: -KEY_STEP, y: 0 }, ArrowRight: { x: KEY_STEP, y: 0 }, ArrowUp: { x: 0, y: -KEY_STEP }, ArrowDown: { x: 0, y: KEY_STEP },
}[key]);

/** A view in a window of its own: pulled at its head, resized at every edge, folded to its title. */
function ViewWindow({ view, name, at: wished, rank, onPhone }: {
  view: AppView;
  name: string;
  at: WindowOfView;
  /** How many windows are behind it. */
  rank: number;
  onPhone: { tabs: readonly AppView[]; shown: string | undefined } | undefined;
}) {
  const { t } = useI18n();
  const { id } = view;
  const room = { width: useWidth(), height: useHeight() };
  const { activeCursor, startPointerDrag } = usePointerDrag();
  const at = inSight(wished, room);
  const { x, y, width, height, isFolded = false } = at;

  const onPullHead = (event: PointerEvent<HTMLElement>) => {
    if (event.button !== 0 || (event.target as Element).closest('button:not([data-grip])')) return;
    const { clientX, clientY } = event;
    startPointerDrag(event, 'grabbing', move => placeWindow(id, { x: x + move.clientX - clientX, y: y + move.clientY - clientY, height }), { after: 3 });
  };
  const onKeys = (change: (step: { x: number; y: number }) => Partial<WindowOfView>) => (event: KeyboardEvent) => {
    const step = stepOf(event);
    if (!step) return;
    event.preventDefault();
    placeWindow(id, change(step));
  };
  const Fold = isFolded ? ExpandMoreRounded : ExpandLessRounded;
  return (
    <>
      <StandingView
        view={view}
        name={name}
        isShown={onPhone ? id === onPhone.shown : true}
        isFolded={isFolded && !onPhone}
        onPhone={onPhone?.tabs}
        className={styles.window}
        style={{
          '--x': `${x}px`, '--y': `${y}px`, '--width': `${width}px`, '--height': `${height}px`, '--rank': rank,
        } as CSSProperties}
        onUse={() => raise(id)}
        onPullHead={onPullHead}
        grip={(
          <IconButton size="small" data-grip aria-label={t('views.window.move', { view: name })} onKeyDown={onKeys(step => ({ x: x + step.x, y: y + step.y, height }))}>
            <DragIndicatorRounded fontSize="small" />
          </IconButton>
        )}
        buttons={(
          <>
            {view.chatId !== undefined && <ChatOfView chatId={view.chatId} />}
            <Tooltip title={t(isFolded ? 'views.unfold' : 'views.fold')} disableInteractive>
              <IconButton
                size="small"
                aria-expanded={!isFolded}
                aria-label={t(isFolded ? 'views.unfold' : 'views.fold')}
                onClick={() => placeWindow(id, { isFolded: !isFolded })}
              >
                <Fold fontSize="small" />
              </IconButton>
            </Tooltip>
          </>
        )}
        last={(
          <Tooltip title={t('views.close')} disableInteractive>
            <IconButton size="small" aria-label={t('views.closeThis', { view: name })} onClick={() => void closeByHand(id)}><CloseRounded fontSize="small" /></IconButton>
          </Tooltip>
        )}
      >
        {!isFolded && !onPhone && !view.isLarge && (
          <ResizeHandles
            label={t('views.window.size', { view: name })}
            onKeyDown={onKeys(step => ({ width: width + step.x, height: height + step.y }))}
            onPull={(event, direction, cursor) => {
              if (event.button !== 0) return;
              const { clientX, clientY } = event;
              startPointerDrag(event, cursor, move => placeWindow(
                id, resizeFloatingRect({ x, y, width, height }, direction, move.clientX - clientX, move.clientY - clientY, room, LEAST),
              ));
            }}
          />
        )}
      </StandingView>
      <PointerDragShield cursor={activeCursor} />
    </>
  );
}

/** All windows with views, above every page. */
export function Windows() {
  const isPhone = useIsSmallWindow();
  const nameOf = useViewName();
  const windows = useAppViews(({ views }) => views.filter(({ spot }) => spot === 'window'));
  const tabs = useAppViews(viewsOnPhone);
  const shown = useAppViews(({ onPhone }) => onPhone);
  const ranked = windows.toSorted((left, right) => left.window!.level - right.window!.level);
  /** The page of an app tells nobody that it has the keyboard, so the window somebody clicked into is looked for. */
  useInterval(() => {
    const view = document.activeElement?.closest<HTMLElement>('[data-view]')?.dataset.view;
    if (view) raise(view);
  }, windows.length > 1 && !isPhone ? 300 : null);
  return windows.toSorted((left, right) => left.id < right.id ? -1 : 1).map(view => (
    <ViewWindow key={view.id} view={view} name={nameOf(view, windows)} at={view.window!} rank={ranked.indexOf(view)} onPhone={isPhone ? { tabs, shown } : undefined} />
  ));
}

/** On a phone: leads to the windows from every page, unless the chat on it does already. */
export default function WindowsRow() {
  const isPhone = useIsSmallWindow();
  const windows = useAppViews(({ views, chatOnPage }) => chatOnPage === undefined ? views.filter(({ spot }) => spot === 'window') : []);
  return isPhone ? <PhoneRow views={windows} /> : null;
}
