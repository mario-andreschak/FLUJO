"use client";

import React, {
  createContext, useCallback, useContext, useMemo, useRef, useState, type CSSProperties,
} from 'react';
import ArrowBackRounded from '@mui/icons-material/ArrowBackRounded';
import MenuRounded from '@mui/icons-material/MenuRounded';
import { useMediaQuery } from '@mui/material';
import { usePathname } from 'next/navigation';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useBrowserValue } from '@/frontend/hooks/useBrowserValue';
import { useResetOnChange } from '@/frontend/hooks/useResetOnChange';
import { useUiPreference } from '@/frontend/hooks/useUiPreference';
import { isOnHomeScreen, phoneKind } from '@/frontend/phone/thisPhone';
import { stepBack } from '@/frontend/utils/onTop';
import {
  COLUMN_BESIDE_PAGE, columnWidth, FOLDED, FOLDED_IN_WORLD, NARROWEST, PAGE_KEEPS, USUAL_WIDTH, WIDTH,
} from './columnWidth';
import PageRoom from './PageRoom';
import Sheet from './Sheet';
import styles from './AppFrame.module.css';

const KEY_STEP = 16;

const widest = () => Math.max(NARROWEST, window.innerWidth - PAGE_KEEPS);
const fitting = (width: number) => Math.min(widest(), Math.max(NARROWEST, Math.round(width)));

export interface Frame {
  /** `open`: beside the page. `narrow`: only its icons. `away`: behind the menu button, over the page when opened. */
  column: 'open' | 'narrow' | 'away';
  /** Makes the column narrow or wide again. */
  setNarrow: (narrow: boolean) => void;
  /** Something was chosen: a column that lies over the page goes away. */
  done: () => void;
  openColumn: () => void;
  /** A column that lies over the page stays while the page below it becomes this one. */
  stayFor: (pathname: string) => void;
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

export function WaitingBadge({ count, beside = false }: { count: number; beside?: boolean }) {
  const { formatNumber } = useI18n();
  return count > 0 ? <span className={styles.badge} data-beside={beside || undefined} aria-hidden>{formatNumber(count)}</span> : null;
}

/** Opened from the home screen of an iPhone or iPad there is no way back but a gesture few people know. Android has its own button. */
function BackButton() {
  const { t } = useI18n();
  usePathname();
  const isWanted = useBrowserValue(() => isOnHomeScreen() && phoneKind() === 'apple' && window.history.length > 1, false);
  if (!isWanted) return null;
  return (
    <button type="button" className={styles.menuButton} data-menu-button aria-label={t('common.back')} onClick={() => stepBack()}>
      <ArrowBackRounded aria-hidden />
    </button>
  );
}

/** Leads back and opens the column, where the window has no such thing. A page whose own head never scrolls away may put it there. */
export function MenuButton() {
  return <><ColumnButton /><BackButton /></>;
}

function ColumnButton() {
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
      data-has-count={waiting > 0 || undefined}
      onClick={openColumn}
    >
      <MenuRounded aria-hidden />
      <WaitingBadge count={waiting} beside />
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

export interface AppFrameProps {
  /** The column at the left, normally a `Sidebar`. */
  column: React.ReactNode;
  waiting: number;
  /** The World needs the room: there the column is folded unless the person opens it. */
  isWorld: boolean;
  /** Short messages. They stand over the page. */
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
  const [staysFor, stayFor] = useState<string>();
  useResetOnChange(usePathname(), pathname => {
    if (pathname !== staysFor) setOpened(false);
    stayFor(undefined);
  });

  const done = useCallback(() => {
    setOpened(false);
    stayFor(undefined);
  }, []);
  const openColumn = useCallback(() => setOpened(true), []);
  const place = !beside ? 'away' : narrow ? 'narrow' : 'open';
  const frame = useMemo<Frame>(
    () => ({ column: place, setNarrow, done, openColumn, stayFor, waiting, scrolled }),
    [place, setNarrow, done, openColumn, waiting],
  );

  return (
    <FrameContext value={frame}>
      <div
        className={styles.frame}
        data-app-frame
        style={{ '--page-left': beside ? columnWidth(narrow, width) : '0px' } as CSSProperties}
      >
        {notices}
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
          </Sheet>
        )}
        <PageRoom above={<><div className={styles.menuRow}><MenuButton /></div>{above}</>} below={below}>
          {children}
        </PageRoom>
      </div>
    </FrameContext>
  );
}
