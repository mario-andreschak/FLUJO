"use client";

import React, { memo, useLayoutEffect, useState } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { Tooltip, useMediaQuery } from '@mui/material';
import AddRounded from '@mui/icons-material/AddRounded';
import ChevronLeftRounded from '@mui/icons-material/ChevronLeftRounded';
import ChevronRightRounded from '@mui/icons-material/ChevronRightRounded';
import CloseRounded from '@mui/icons-material/CloseRounded';
import PriorityHighRounded from '@mui/icons-material/PriorityHighRounded';
import { useMyRights } from '@/frontend/access/rights';
import { chooseView } from '@/frontend/appViews/opening';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useOnTheWay } from '@/frontend/hooks/useOnTheWay';
import { usePageAhead } from '@/frontend/hooks/usePagesAhead';
import { START } from '@/frontend/utils/chatAddresses';
import { useFrame, WaitingBadge } from './AppFrame';
import { DASHBOARD, isAt, morePlaces, places, type Place } from './places';
import styles from './Sidebar.module.css';

/** Where the places would leave little room for the chats, they scroll away with them. */
const LITTLE_ROOM = '(max-height: 640px), (pointer: coarse)';

/** A click that opens the page here, not in another tab or window. */
export function isPlainClick(event: React.MouseEvent): boolean {
  return !event.defaultPrevented && event.button === 0
    && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey;
}

/** Beside a page: goes to where the column was scrolled when it was last drawn, and remembers it from now on. */
function keepScrollPlace(scroller: HTMLElement, scrolled: React.RefObject<number>) {
  scroller.scrollTop = scrolled.current;
  const remember = () => { scrolled.current = scroller.scrollTop; };
  scroller.addEventListener('scroll', remember, { passive: true });
  return () => scroller.removeEventListener('scroll', remember);
}

/** For the click on a link in the column: a column over the page goes away. */
function useGoing() {
  const frame = useFrame();
  return (event: React.MouseEvent) => { if (isPlainClick(event)) frame?.done(); };
}

interface LooksOfPlaces {
  /** Without words, which then show on hover and focus. */
  iconsOnly: boolean;
  onIcons: boolean;
}

const PlaceLink = memo(function PlaceLink({ place: { icon: Icon, tour, name: key, path }, isHere, iconsOnly, onIcons }: LooksOfPlaces & {
  place: Place;
  isHere: boolean;
}) {
  const { t } = useI18n();
  const going = useGoing();
  const fetchAhead = usePageAhead();
  const name = t(key);
  const isIcon = iconsOnly;
  return (
    <Tooltip title={isIcon ? name : ''} placement={iconsOnly ? 'right' : 'top'}>
      <Link
        href={path}
        prefetch={false}
        className={styles.place}
        data-tour={tour}
        aria-current={isHere ? 'page' : undefined}
        aria-label={isIcon ? name : undefined}
        onClick={going}
        onPointerEnter={() => fetchAhead(path)}
        onFocus={() => fetchAhead(path)}
      >
        {(onIcons || isIcon) && <Icon aria-hidden />}
        {!isIcon && <span>{name}</span>}
      </Link>
    </Tooltip>
  );
});

/** In the row of the dashboard: opens a view of an app where the person is. */
const OpenView = memo(function OpenView({ iconsOnly }: Pick<LooksOfPlaces, 'iconsOnly'>) {
  const { t } = useI18n();
  const frame = useFrame();
  const name = t('views.choose.title');
  return (
    <Tooltip title={name} placement="right" disableInteractive>
      <button
        type="button"
        className={iconsOnly ? styles.place : styles.fold}
        aria-label={name}
        aria-haspopup="dialog"
        onClick={() => {
          frame?.done();
          chooseView();
        }}
      >
        <AddRounded aria-hidden />
      </button>
    </Tooltip>
  );
});

const pathnameOf = ({ pathname }: URL) => pathname;

function PlaceLinks({ of, className, ...looks }: LooksOfPlaces & { of: Place[]; className: string }) {
  const pathname = useOnTheWay(usePathname(), pathnameOf);
  const rights = useMyRights();
  const isShown = ({ needs }: Place) => !needs || !rights || rights.includes(needs);
  return (
    <ul className={className}>
      {of.filter(isShown).map(place => (
        <li key={place.path}>
          <PlaceLink place={place} isHere={isAt(place, pathname)} {...looks} />
          {place.path === DASHBOARD && <OpenView iconsOnly={looks.iconsOnly} />}
        </li>
      ))}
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

/** What stands in the column at the left: where one is, the pages of FLUJO and the chats. */
export default function Sidebar({ workspace, head, isSearching, children, below }: SidebarProps) {
  const { t, formatNumber } = useI18n();
  const frame = useFrame();
  const going = useGoing();
  const fetchAhead = usePageAhead();
  const scrollsAll = useMediaQuery(LITTLE_ROOM, { noSsr: true });
  const [scroller, setScroller] = useState<HTMLElement | null>(null);
  const narrow = frame?.column === 'narrow';
  /** Over a page, somebody opens it to go somewhere: it begins with the pages, then what needs the person. */
  const scrolled = frame?.column === 'away' ? undefined : frame?.scrolled;

  useLayoutEffect(
    () => scroller && scrolled ? keepScrollPlace(scroller, scrolled) : undefined,
    [scroller, scrolled],
  );

  const list = <PlaceLinks of={places} className={styles.places} iconsOnly={narrow} onIcons />;
  const waiting = narrow ? frame?.waiting ?? 0 : 0;
  const [foldName, FoldIcon, onFold] = frame?.column === 'away'
    ? [t('ui.close'), CloseRounded, frame.done] as const
    : [t(narrow ? 'frame.unfold' : 'frame.fold'), narrow ? ChevronRightRounded : ChevronLeftRounded, () => frame?.setNarrow(!narrow)] as const;
  const fold = frame && (
    <Tooltip key="fold" title={foldName} placement="right">
      <button
        type="button"
        className={styles.fold}
        aria-label={foldName}
        onClick={onFold}
      >
        <FoldIcon aria-hidden />
      </button>
    </Tooltip>
  );
  const brand = (name: string) => (
    <Tooltip title={narrow ? t('frame.start') : ''} placement="right">
      <Link
        href={START}
        prefetch={false}
        className={styles.brand}
        aria-label={t('frame.start')}
        onClick={going}
        onPointerEnter={() => fetchAhead(START)}
        onFocus={() => fetchAhead(START)}
      >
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
        {waiting > 0 && (
          <Tooltip title={`${t('chat.list.group.needsYou')}, ${formatNumber(waiting)}`} placement="right">
            <button
              type="button"
              className={`${styles.place} ${styles.needsYou}`}
              aria-label={`${t('chat.list.group.needsYou')}, ${formatNumber(waiting)}`}
              onClick={() => frame?.setNarrow(false)}
            >
              <PriorityHighRounded aria-hidden />
              <WaitingBadge count={waiting} beside />
            </button>
          </Tooltip>
        )}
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
