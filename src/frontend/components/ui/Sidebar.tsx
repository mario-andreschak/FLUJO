"use client";

import React, { useLayoutEffect, useState } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { Tooltip, useMediaQuery } from '@mui/material';
import ChevronLeftRounded from '@mui/icons-material/ChevronLeftRounded';
import ChevronRightRounded from '@mui/icons-material/ChevronRightRounded';
import CloseRounded from '@mui/icons-material/CloseRounded';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { interceptNavigation } from '@/frontend/utils/navigationGuard';
import { useFrame, WaitingBadge } from './AppFrame';
import { isAt, morePlaces, places, type Place } from './places';
import styles from './Sidebar.module.css';

/** Where the places would leave little room for the chats, they scroll away with them. */
const LITTLE_ROOM = '(max-height: 640px), (pointer: coarse)';

/** A click that opens the page here, not in another tab or window. */
export function isPlainClick(event: React.MouseEvent): boolean {
  return !event.defaultPrevented && event.button === 0
    && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey;
}

/** Goes to where the column was scrolled when it was last drawn, and remembers it from now on. */
function keepScrollPlace(scroller: HTMLElement, scrolled: React.RefObject<number>) {
  scroller.scrollTop = scrolled.current;
  const remember = () => { scrolled.current = scroller.scrollTop; };
  scroller.addEventListener('scroll', remember, { passive: true });
  return () => scroller.removeEventListener('scroll', remember);
}

/** For the click on a link in the column: a page with unsaved work is asked first, and a column over the page goes away. */
export function useGoing() {
  const frame = useFrame();
  const router = useRouter();
  return (event: React.MouseEvent, path: string) => {
    if (!isPlainClick(event)) return;
    if (interceptNavigation(() => router.push(path))) event.preventDefault();
    frame?.done();
  };
}

function PlaceLinks({ of, className, iconsOnly, onIcons }: {
  of: Place[];
  className: string;
  /** Without words, which then show on hover and focus. */
  iconsOnly: boolean;
  onIcons: boolean;
}) {
  const { t } = useI18n();
  const going = useGoing();
  const pathname = usePathname();
  return (
    <ul className={className}>
      {of.map(({ within = [], icon: Icon, tour, ...place }) => {
        const name = t(place.name);
        const open = within.find(page => isAt(page, pathname));
        const isHere = open !== undefined || isAt(place, pathname);
        return (
          <li key={place.path}>
            <Tooltip title={iconsOnly ? name : ''} placement="right">
              <Link
                href={place.path}
                prefetch
                className={styles.place}
                data-tour={tour}
                aria-current={isHere ? (open && !iconsOnly ? 'true' : 'page') : undefined}
                aria-label={iconsOnly ? name : undefined}
                onClick={event => going(event, place.path)}
              >
                {onIcons && <Icon aria-hidden />}
                {!iconsOnly && <span>{name}</span>}
              </Link>
            </Tooltip>
            {isHere && !iconsOnly && within.length > 0 && (
              <ul className={styles.within}>
                {within.map(page => (
                  <li key={page.path}>
                    <Link
                      href={page.path}
                      prefetch
                      className={styles.place}
                      aria-current={page === open ? 'page' : undefined}
                      onClick={event => going(event, page.path)}
                    >
                      <span>{t(page.name)}</span>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </li>
        );
      })}
    </ul>
  );
}

export interface SidebarProps {
  /** Beside the name of the program: which workspace this is. */
  workspace: React.ReactNode;
  /** Above the places, for example a button and a search. */
  head: (narrow: boolean) => React.ReactNode;
  /** What was searched for needs the room of the places. */
  isSearching: boolean;
  /** The part that scrolls, if there is one. It gets the element that does. */
  children?: (scroller: HTMLElement | null) => React.ReactNode;
  /** Stands under the part that scrolls, so it is always seen and nothing in that part moves when it comes. */
  below?: React.ReactNode;
}

const START = '/';

/** What stands in the column at the left: where one is, the pages of FLUJO and the chats. */
export default function Sidebar({ workspace, head, isSearching, children, below }: SidebarProps) {
  const { t, tp } = useI18n();
  const frame = useFrame();
  const going = useGoing();
  const scrollsAll = useMediaQuery(LITTLE_ROOM, { noSsr: true });
  const [scroller, setScroller] = useState<HTMLElement | null>(null);
  const narrow = frame?.column === 'narrow';
  const scrolled = frame?.scrolled;

  useLayoutEffect(
    () => scroller && scrolled ? keepScrollPlace(scroller, scrolled) : undefined,
    [scroller, scrolled],
  );

  const list = <PlaceLinks of={places} className={styles.places} iconsOnly={narrow} onIcons />;
  const waiting = narrow ? frame?.waiting ?? 0 : 0;
  const [foldName, FoldIcon, onFold] = frame?.column === 'away'
    ? [t('ui.close'), CloseRounded, frame.done] as const
    : [t(narrow ? 'frame.unfold' : 'frame.fold'), narrow ? ChevronRightRounded : ChevronLeftRounded, () => frame?.setNarrow(!narrow)] as const;
  const foldLabel = waiting ? `${foldName}, ${tp('frame.needsYou', waiting)}` : foldName;
  const fold = frame && (
    <Tooltip key="fold" title={foldLabel} placement="right">
      <button
        type="button"
        className={styles.fold}
        aria-label={foldLabel}
        onClick={onFold}
      >
        <FoldIcon aria-hidden />
        <WaitingBadge count={waiting} />
      </button>
    </Tooltip>
  );
  const brand = (name: string) => (
    <Tooltip title={narrow ? t('frame.start') : ''} placement="right">
      <Link href={START} prefetch className={styles.brand} aria-label={t('frame.start')} onClick={event => going(event, START)}>
        {name}
      </Link>
    </Tooltip>
  );

  if (narrow) {
    return (
      <div className={`${styles.column} ${styles.narrow}`}>
        <div className={styles.top}>{brand('F')}{fold}</div>
        <div className={styles.head}>{head(true)}</div>
        <nav aria-label={t('frame.places')}>{list}</nav>
        <nav className={styles.foot} aria-label={t('frame.morePlaces')}>
          <PlaceLinks of={morePlaces} className={styles.places} iconsOnly onIcons />
        </nav>
      </div>
    );
  }

  const nav = !isSearching && <nav aria-label={t('frame.places')}>{list}</nav>;
  return (
    <div className={styles.column}>
      <div className={styles.top}>
        {brand('FLUJO')}
        <div className={styles.workspace}>{workspace}</div>
        {fold}
      </div>
      <div className={styles.head}>{head(false)}</div>
      {!scrollsAll && nav}
      <div ref={setScroller} className={styles.scroller}>
        {scrollsAll && nav}
        {children?.(scroller)}
      </div>
      {below}
      <nav aria-label={t('frame.morePlaces')}>
        <PlaceLinks of={morePlaces} className={styles.foot} iconsOnly={false} onIcons={false} />
      </nav>
    </div>
  );
}
