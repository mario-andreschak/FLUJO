"use client";

import React, {
  createContext, useCallback, useContext, useLayoutEffect, useMemo, useRef, useState, type CSSProperties,
} from 'react';
import MenuRounded from '@mui/icons-material/MenuRounded';
import { useMediaQuery } from '@mui/material';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useResetOnChange } from '@/frontend/hooks/useResetOnChange';
import { useUiPreference } from '@/frontend/hooks/useUiPreference';
import {
  COLUMN_BESIDE_PAGE, columnWidth, FOLDED, FOLDED_IN_WORLD, NARROWEST, USUAL_WIDTH, WIDTH,
} from './columnWidth';
import Sheet from './Sheet';
import styles from './AppFrame.module.css';

const KEY_STEP = 16;

const widest = () => Math.max(NARROWEST, Math.round(window.innerWidth / 2));
const fitting = (width: number) => Math.min(widest(), Math.max(NARROWEST, Math.round(width)));

export interface Frame {
  /** `open`: beside the page. `narrow`: only its icons. `away`: behind the menu button, over the page when opened. */
  column: 'open' | 'narrow' | 'away';
  /** Makes the column narrow or wide again. */
  setNarrow: (narrow: boolean) => void;
  /** Something was chosen: a column that lies over the page goes away. */
  done: () => void;
  openColumn: () => void;
  /** What waits for the person. */
  waiting: number;
  /** How far the column was scrolled, for the next time it is drawn. */
  scrolled: React.RefObject<number>;
}

const FrameContext = createContext<Frame | undefined>(undefined);

/** The frame around the page, or nothing on a page that has none. */
export function useFrame(): Frame | undefined {
  return useContext(FrameContext);
}

export function WaitingBadge({ count }: { count: number }) {
  const { formatNumber } = useI18n();
  return count > 0 ? <span className={styles.badge} aria-hidden>{formatNumber(count)}</span> : null;
}

/** Opens the column where it does not stand beside the page. `PageHead` puts it before the title of the page. */
export function MenuButton() {
  const { t, tp } = useI18n();
  const frame = useFrame();
  if (frame?.column !== 'away') return null;
  const { waiting, openColumn } = frame;
  return (
    <button
      type="button"
      className={styles.menuButton}
      data-menu-button
      aria-label={[t('frame.menu'), ...(waiting ? [tp('frame.needsYou', waiting)] : [])].join(', ')}
      aria-haspopup="dialog"
      onClick={openColumn}
    >
      <MenuRounded aria-hidden />
      <WaitingBadge count={waiting} />
    </button>
  );
}

function Edge({ width, onWidth, onDone }: {
  width: number;
  onWidth: (width: number) => void;
  onDone: (width: number) => void;
}) {
  const { t } = useI18n();
  const [grip, setGrip] = useState<number>();
  const release = () => {
    if (grip === undefined) return;
    setGrip(undefined);
    onDone(width);
  };
  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={t('frame.width')}
      aria-valuemin={NARROWEST}
      aria-valuemax={widest()}
      aria-valuenow={width}
      tabIndex={0}
      className={styles.edge}
      data-moving={grip === undefined ? undefined : true}
      onPointerDown={event => {
        if (event.button !== 0) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        setGrip(event.clientX - width);
      }}
      onPointerMove={event => { if (grip !== undefined) onWidth(fitting(event.clientX - grip)); }}
      onPointerUp={release}
      onPointerCancel={release}
      onDoubleClick={() => onDone(USUAL_WIDTH)}
      onKeyDown={event => {
        const next = {
          ArrowLeft: width - KEY_STEP, ArrowRight: width + KEY_STEP, Home: NARROWEST, End: widest(),
        }[event.key];
        if (next === undefined) return;
        event.preventDefault();
        onDone(fitting(next));
      }}
    />
  );
}

/** Stands at the top or the bottom of the window beside the column, and tells the page how much room it takes. */
function Strip({ at, children }: { at: 'top' | 'bottom'; children: React.ReactNode }) {
  const strip = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = strip.current;
    const page = element?.parentElement;
    if (!element || !page) return undefined;
    const tell = () => page.style.setProperty(`--strip-${at}`, `${element.offsetHeight}px`);
    tell();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(tell);
    observer.observe(element);
    return () => observer.disconnect();
  }, [at]);
  return <div ref={strip} className={styles.strip} data-at={at}>{children}</div>;
}

export interface AppFrameProps {
  /** The column at the left, normally a `Sidebar`. */
  column: React.ReactNode;
  waiting: number;
  /** The World needs the room: there the column is folded unless the person opens it. */
  isWorld: boolean;
  /** Short messages. They stand over the page, and over the column while that lies on the page. */
  notices?: React.ReactNode;
  /** Lines at the top that concern every page. They take their own room. */
  above?: React.ReactNode;
  /** What stays at the bottom of every page. It takes its own room. */
  below?: React.ReactNode;
  children: React.ReactNode;
}

/** One column at the left and the page at the right, on every page. */
export default function AppFrame({ column, waiting, isWorld, notices, above, below, children }: AppFrameProps) {
  const { t } = useI18n();
  const beside = useMediaQuery(COLUMN_BESIDE_PAGE, { noSsr: true });
  const usual = useUiPreference(FOLDED, false);
  const inWorld = useUiPreference(FOLDED_IN_WORLD, true);
  const [narrow, setNarrow] = isWorld ? inWorld : usual;
  const [saved, setSaved] = useUiPreference(WIDTH, USUAL_WIDTH);
  const [moving, setMoving] = useState<number>();
  const [opened, setOpened] = useState(false);
  const scrolled = useRef(0);
  const width = moving ?? saved;
  const isOver = opened && !beside;
  useResetOnChange(beside, () => setOpened(false));

  const done = useCallback(() => setOpened(false), []);
  const openColumn = useCallback(() => setOpened(true), []);
  const place = !beside ? 'away' : narrow ? 'narrow' : 'open';
  const frame = useMemo<Frame>(
    () => ({ column: place, setNarrow, done, openColumn, waiting, scrolled }),
    [place, setNarrow, done, openColumn, waiting],
  );

  return (
    <FrameContext value={frame}>
      <div
        className={styles.frame}
        style={{ '--page-left': beside ? columnWidth(narrow, width) : '0px' } as CSSProperties}
      >
        {beside ? (
          <div className={styles.side}>
            {column}
            {!narrow && (
              <Edge
                width={width}
                onWidth={setMoving}
                onDone={next => {
                  setMoving(undefined);
                  setSaved(next);
                }}
              />
            )}
          </div>
        ) : (
          <Sheet side="left" open={isOver} title={t('frame.column')} onClose={done}>
            {column}
            {notices}
          </Sheet>
        )}
        <div className={styles.page}>
          <Strip at="top">
            <div className={styles.menuRow}><MenuButton /></div>
            {above}
          </Strip>
          {children}
          <Strip at="bottom">{below}</Strip>
        </div>
        {!isOver && notices}
      </div>
    </FrameContext>
  );
}
