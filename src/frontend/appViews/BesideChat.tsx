'use client';

import { useEffect, useRef, useState, type CSSProperties, type PointerEvent, type ReactNode, type RefObject } from 'react';
import { useStore } from 'zustand';
import { PointerDragShield, usePointerDrag } from './pulling';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useIsSmallWindow } from '@/frontend/hooks/useIsSmallWindow';
import { DropPlaces, dropAt, type Drop } from './DropPlaces';
import { fitSides, LEAST, type Fitted } from './fit';
import { PhoneRow } from './PhoneViews';
import { panelId, SideBar } from './SideBar';
import { inFront, isSide, liked, putBeside, putInOrder, setSize, tabsOf, viewsOnPhone } from './sides';
import { StandingView } from './StandingView';
import { useAppViews } from './useAppViews';
import { useViewName } from './useViewName';
import { appViews, SIDES, type AppView, type Side, type SideOfChat } from './views';
import styles from './views.module.css';
import { putInWindow } from './windowPlace';

const KEY_STEP = 24;
const none = {};
const isBeside = (side: Side) => side === 'left' || side === 'right';

function useRoom(element: RefObject<HTMLElement | null>): { width: number; height: number } {
  const [room, setRoom] = useState({ width: Infinity, height: Infinity });
  useEffect(() => {
    if (!element.current || typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(([{ contentRect: { width, height } }]) => setRoom({ width, height }));
    observer.observe(element.current);
    return () => observer.disconnect();
  }, [element]);
  return room;
}

/** The edge between the talk and a side: pulled, or moved with the arrow keys. */
function Edge({ side, fitted: { size, most } }: { side: Side; fitted: Fitted }) {
  const { t } = useI18n();
  const { activeCursor, startPointerDrag } = usePointerDrag();
  const isUpright = isBeside(side);
  const grows = side === 'left' || side === 'top' ? 1 : -1;
  const change = (to: number) => setSize(side, Math.max(LEAST[side], Math.min(most, to)));
  const keys: Record<string, number> = {
    [isUpright ? 'ArrowRight' : 'ArrowDown']: size + KEY_STEP * grows,
    [isUpright ? 'ArrowLeft' : 'ArrowUp']: size - KEY_STEP * grows,
    Home: LEAST[side],
    End: most,
  };
  return (
    <>
      <div
        role="separator"
        aria-orientation={isUpright ? 'vertical' : 'horizontal'}
        aria-label={t('views.size', { views: t(`views.side.${side}`) })}
        aria-valuenow={size}
        aria-valuemin={LEAST[side]}
        aria-valuemax={Number.isFinite(most) ? most : undefined}
        tabIndex={0}
        className={styles.edge}
        data-moving={activeCursor ? true : undefined}
        onPointerDown={event => {
          if (event.button !== 0) return;
          const { clientX, clientY } = event;
          startPointerDrag(event, isUpright ? 'col-resize' : 'row-resize', move =>
            change(size + grows * (isUpright ? move.clientX - clientX : move.clientY - clientY)));
        }}
        onKeyDown={event => {
          const to = keys[event.key];
          if (to === undefined) return;
          event.preventDefault();
          change(to);
        }}
      />
      <PointerDragShield cursor={activeCursor} />
    </>
  );
}

/**
 * One side of the talk. The views of all chats that stand on this side are here all the time, and only those of this chat
 * are to be seen: so another chat, another tab and folding move nothing in the document.
 */
function SideOfTalk({ chatId, side, here, views, state, fitted, onPhone, before, onPull }: {
  chatId: string;
  side: Side;
  here: readonly AppView[];
  views: readonly AppView[];
  state: SideOfChat | undefined;
  fitted: Fitted | undefined;
  /** On a phone: all views of this chat, and the one that has the screen. */
  onPhone: { tabs: readonly AppView[]; shown: string | undefined } | undefined;
  before: string | undefined;
  onPull: (event: PointerEvent<HTMLElement>, view: AppView) => void;
}) {
  const { t } = useI18n();
  const nameOf = useViewName();
  const active = inFront(here, state);
  const isOpen = fitted?.isOpen ?? false;
  const isSplit = state?.isSplit === true && here.length > 1;
  const isShown = (view: AppView) => onPhone
    ? view.id === onPhone.shown && onPhone.tabs.includes(view)
    : isOpen && here.includes(view) && (isSplit || view === active);
  return (
    <aside
      className={styles.side}
      data-side={side}
      data-open={isOpen && !onPhone || undefined}
      data-none={!fitted || onPhone !== undefined || undefined}
      aria-label={t(`views.side.${side}`)}
    >
      {active && !onPhone && (
        <SideBar chatId={chatId} side={side} tabs={here} active={active} isOpen={isOpen} isSplit={isSplit} before={before} onPull={onPull} />
      )}
      <div className={styles.panels} data-split={isSplit || undefined}>
        {views.map(view => (
          <StandingView
            key={view.id}
            id={panelId(view.id)}
            view={view}
            name={nameOf(view, here)}
            isShown={isShown(view)}
            onPhone={onPhone?.tabs}
            hasHead={isSplit}
            style={{ order: here.indexOf(view) }}
          />
        ))}
      </div>
      {isOpen && !onPhone && fitted && <Edge side={side} fitted={fitted} />}
    </aside>
  );
}

/** The talk of a chat with the views of apps around it: at the left and the right, above and below. */
export function BesideChat({ chatId, className, children, ...center }: {
  chatId: string;
  /** For the middle with the talk. */
  className: string;
  'data-new'?: boolean;
  children: ReactNode;
}) {
  const around = useRef<HTMLDivElement>(null);
  const room = useRoom(around);
  const isPhone = useIsSmallWindow();
  const views = useAppViews(all => all.views.filter(({ spot }) => isSide(spot)));
  const ofChat = useAppViews(({ sides }) => sides[chatId]) ?? none as Partial<Record<Side, SideOfChat>>;
  const onPhone = useAppViews(all => viewsOnPhone({ ...all, chatOnPage: chatId }));
  const shownOnPhone = useAppViews(({ onPhone }) => onPhone);
  const sizes = useStore(liked, ({ sizes: all }) => all);
  const { activeCursor, startPointerDrag } = usePointerDrag();
  const [drop, setDrop] = useState<Drop>();

  const here = (side: Side) => tabsOf(views, chatId, side);
  const fitted = fitSides(SIDES.filter(side => here(side).length > 0).map(side => ({
    side, size: sizes[side], isFolded: ofChat[side]?.isFolded ?? false, usedAt: ofChat[side]?.usedAt ?? 0,
  })), room);
  const isAround = Object.keys(fitted).length > 0 && !isPhone;
  useEffect(() => {
    appViews.setState({ chatOnPage: chatId });
    return () => appViews.setState({ chatOnPage: undefined });
  }, [chatId]);
  const px = (side: Side) => `${fitted[side]?.size ?? 0}px`;

  const onPull = (event: PointerEvent<HTMLElement>, view: AppView) => {
    if (event.button !== 0 || event.pointerType === 'touch') return;
    const at = ({ clientX, clientY }: { clientX: number; clientY: number }) => dropAt(around.current!, clientX, clientY);
    startPointerDrag(event, 'grabbing', move => setDrop(at(move)), {
      after: 6,
      onDrop(up) {
        const place = at(up);
        if (place.to === 'window') void putInWindow(view.id, { x: up.clientX, y: up.clientY });
        else if (place.to) void putBeside(view.id, { side: place.to });
        if (place.before !== undefined) putInOrder(view.id, place.before || undefined);
      },
      onEnd: () => setDrop(undefined),
    });
  };
  const side = (which: Side) => (
    <SideOfTalk
      key={which}
      chatId={chatId}
      side={which}
      here={here(which)}
      views={views.filter(({ spot }) => spot === which).sort((left, right) => left.id < right.id ? -1 : 1)}
      state={ofChat[which]}
      fitted={fitted[which]}
      onPhone={isPhone ? { tabs: onPhone, shown: shownOnPhone } : undefined}
      before={drop?.to === which ? drop.before : undefined}
      onPull={onPull}
    />
  );
  return (
    <div
      ref={around}
      className={styles.around}
      data-beside={isAround || undefined}
      data-pulling={activeCursor !== null || undefined}
      style={isAround ? {
        '--left': px('left'), '--right': px('right'), '--top': px('top'), '--bottom': px('bottom'),
      } as CSSProperties : undefined}
    >
      {side('top')}
      {side('left')}
      <div key="talk" className={`${styles.center} ${className}`} {...center}>
        {isPhone && <PhoneRow views={onPhone} />}
        {children}
      </div>
      {side('right')}
      {side('bottom')}
      {activeCursor && <DropPlaces over={drop} />}
      <PointerDragShield cursor={activeCursor} />
    </div>
  );
}
